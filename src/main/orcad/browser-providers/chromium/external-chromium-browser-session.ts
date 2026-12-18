import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { BrowserError } from '../../../browser/browser-error'
import {
  AGENT_BROWSER_BATCH_ARGS,
  agentBrowserBatchInput,
  parseAgentBrowserJsonOutput
} from '../../../browser/agent-browser/protocol/agent-browser-batch-command'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { Screenshot } from '../../../../shared/rpc-contract/browser/browser-observation-params'
import {
  agentBrowserScreenshotArgs,
  readAgentBrowserScreenshot
} from '../../../browser/agent-browser/observation/agent-browser-screenshot-arguments'
import { AGENT_BROWSER_EXEC_TIMEOUT_MS as COMMAND_TIMEOUT_MS } from '../../../browser/agent-browser/helper-process/agent-browser-exec-options'
import { runProcess } from '@orca/process-host'
import { resolveExternalChromiumProfilePath } from './external-chromium-profile-path'
import { externalChromiumAgentBrowserEnvironment } from './external-chromium-agent-browser-environment'
import { AttachedChromiumTabs } from './attached-chromium-tabs'
import {
  AgentBrowserBatch,
  AgentBrowserCreatedTab,
  AgentBrowserEnvelope,
  agentBrowserError,
  parseAgentBrowserTabs,
  normalizeAttachedChromiumTabKeys,
  type AgentBrowserStep,
  type AgentBrowserTab
} from './external-chromium-agent-browser-protocol'

export {
  agentBrowserError,
  agentBrowserEvalCommand,
  parseAgentBrowserTabs,
  type AgentBrowserStep,
  type AgentBrowserTab
} from './external-chromium-agent-browser-protocol'

const MAX_OUTPUT_BYTES = 50 * 1024 * 1024
const CLOSE_TIMEOUT_MS = 5_000

export type OwnedChromiumLaunch = {
  executablePath: string
  browserArgs?: readonly string[]
  provider: 'electron' | 'chromium'
}

export type ExternalChromiumLaunch =
  | OwnedChromiumLaunch
  | { provider: 'chromium'; cdpEndpoint: string }

// A profile held by another Chromium also fails ProcessSingleton; only an access failure means unwritable.
function unwritableProfileLockLine(message: string): string | undefined {
  return message
    .split('\n')
    .find((line) => /SingletonLock: (Permission denied|Read-only file system)/.test(line))
    ?.trim()
}

export class ExternalChromiumBrowserSession {
  private readonly identity: string
  private readonly sessionName: string
  private readonly attachedTabs: AttachedChromiumTabs | null
  private profilePathResolution: Promise<string> | null = null
  private configPathWrite: Promise<string> | null = null

  constructor(
    private readonly agentBrowserPath: string,
    private readonly launch: ExternalChromiumLaunch,
    private readonly statePath: string
  ) {
    this.attachedTabs =
      'cdpEndpoint' in launch ? new AttachedChromiumTabs(this, launch.cdpEndpoint) : null
    this.identity = createHash('sha256')
      .update(`${statePath}:${'cdpEndpoint' in launch ? randomUUID() : launch.provider}`)
      .digest('hex')
      .slice(0, 16)
    this.sessionName = `orca-orcad-${this.identity}`
  }

  private profilePath(): Promise<string> {
    this.profilePathResolution ??=
      'cdpEndpoint' in this.launch
        ? Promise.resolve(join(this.statePath, 'browser-cdp-artifacts'))
        : resolveExternalChromiumProfilePath(this.launch, this.statePath, this.identity)
    return this.profilePathResolution
  }

  // Empty, so agent-browser's defaults (headless, no extensions) apply instead of a user's config.
  private configPath(): Promise<string> {
    if (!this.configPathWrite) {
      const write = (async () => {
        const path = join(this.statePath, 'agent-browser-config.json')
        await mkdir(this.statePath, { recursive: true, mode: 0o700 })
        await writeFile(path, '{}\n', { mode: 0o600 })
        return path
      })()
      // A failed write retries on the next command instead of failing every later one.
      write.catch(() => {
        if (this.configPathWrite === write) {
          this.configPathWrite = null
        }
      })
      this.configPathWrite = write
    }
    return this.configPathWrite
  }

  async start(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    const profilePath = await this.profilePath()
    signal?.throwIfAborted()
    // A relocated snap profile sits outside orcad's private data root; it holds browser state and captures.
    await mkdir(profilePath, { recursive: true, mode: 0o700 })
    await chmod(profilePath, 0o700)
    signal?.throwIfAborted()
    if (this.attachedTabs) {
      return this.attachedTabs.start(signal)
    }
    // Stable sessions survive orcad restarts without --cdp binding; reuse them to preserve live tabs.
    const reusable = await this.readActiveTabId(signal)
    signal?.throwIfAborted()
    if (reusable) {
      return reusable
    }
    // Reclaim the stable name only when no active tab answers.
    await this.stop()
    signal?.throwIfAborted()
    try {
      await this.run(['open', 'about:blank'], { signal })
    } catch (error) {
      // Chromium aborts when it cannot write its profile lock; the driver's generic hint misleads here.
      const lockFailure =
        error instanceof BrowserError ? unwritableProfileLockLine(error.message) : undefined
      if (lockFailure) {
        throw new BrowserError(
          BROWSER_UNAVAILABLE_ERROR_CODE,
          `Chromium cannot lock its profile directory ${profilePath} (${lockFailure}). ` +
            'The browser needs write access there; confinement such as a snap sandbox can block it.'
        )
      }
      throw error
    }
    const opened = await this.readActiveTabId(signal)
    signal?.throwIfAborted()
    if (!opened) {
      throw new BrowserError(
        BROWSER_UNAVAILABLE_ERROR_CODE,
        'The browser launched without an automation target.'
      )
    }
    return opened
  }

  private async readActiveTabId(signal?: AbortSignal): Promise<string | null> {
    try {
      const tabs = await this.readTabs(signal)
      return (tabs.find((tab) => tab.active) ?? tabs[0])?.tabId ?? null
    } catch {
      signal?.throwIfAborted()
      return null
    }
  }

  async stop(): Promise<void> {
    try {
      await this.attachedTabs?.closeAll(CLOSE_TIMEOUT_MS).catch(() => undefined)
      await this.run(['close'], { timeoutMs: CLOSE_TIMEOUT_MS })
    } catch {
      // Closing an already-dead browser is complete cleanup.
    }
  }

  async createTab(url: string): Promise<string> {
    if (this.attachedTabs) {
      return this.attachedTabs.create(url)
    }
    const { tabId } = AgentBrowserCreatedTab.parse(await this.run(['tab', 'new', url]))
    return tabId
  }

  async closeTab(tabId: string): Promise<void> {
    if (this.attachedTabs) {
      return this.attachedTabs.close(tabId)
    }
    await this.run(['tab', 'close', tabId])
  }

  async selectPage(agentPageId: string): Promise<{ switched: boolean; tab?: AgentBrowserTab }> {
    const tab = (await this.readTabs()).find((candidate) => candidate.tabId === agentPageId)
    // Selecting any tab, even the active one, discards the refs of the last snapshot.
    if (tab?.active) {
      return { switched: false, tab }
    }
    await this.run(['tab', agentPageId])
    return { switched: true, tab }
  }

  async readTabs(signal?: AbortSignal): Promise<AgentBrowserTab[]> {
    return parseAgentBrowserTabs(await this.run(['tab'], { signal }))
  }

  async screenshot(params: Record<string, unknown>, full: boolean): Promise<unknown> {
    const options = Screenshot.parse(params)
    const raw = await this.run(
      agentBrowserScreenshotArgs(options, { outputDir: await this.profilePath(), fullPage: full }),
      { cliArgv: true }
    )
    return readAgentBrowserScreenshot(raw, options.format ?? 'png', (bytes) =>
      bytes.toString('base64')
    )
  }

  async pdf(): Promise<unknown> {
    const outputPath = join(await this.profilePath(), `capture-${randomUUID()}.pdf`)
    await this.run(['pdf', outputPath])
    const data = (await readFile(outputPath)).toString('base64')
    await rm(outputPath, { force: true }).catch(() => undefined)
    return { data }
  }

  async run(
    command: readonly string[],
    options: {
      timeoutMs?: number
      signal?: AbortSignal
      /** Raw CLI tokens: global options apply, so only for Orca-authored or passthrough lines. */
      cliArgv?: boolean
    } = {}
  ): Promise<unknown> {
    const { envelope, stderr } = await this.execute(
      options.cliArgv ? [...command, '--json'] : AGENT_BROWSER_BATCH_ARGS,
      options.cliArgv ? undefined : agentBrowserBatchInput(command),
      options,
      (stdout) => AgentBrowserEnvelope.parse(parseAgentBrowserJsonOutput(stdout, options))
    )
    if (!envelope.success) {
      throw agentBrowserError(this.redactEndpoint(envelope.error ?? stderr))
    }
    return this.attachedTabs
      ? normalizeAttachedChromiumTabKeys(command, envelope.data)
      : envelope.data
  }

  /** Runs commands in one helper process; `bail` stops at the first failed step. */
  async runSteps(
    commands: readonly (readonly string[])[],
    options: { bail?: boolean; timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<AgentBrowserStep[]> {
    const { envelope, stderr } = await this.execute(
      [...AGENT_BROWSER_BATCH_ARGS, ...(options.bail ? ['--bail'] : [])],
      agentBrowserBatchInput(...commands),
      options,
      (stdout) => AgentBrowserBatch.parse(parseAgentBrowserJsonOutput(stdout, { cliArgv: true }))
    )
    // A launch or daemon failure answers the whole batch with one envelope.
    if (!envelope.success || !envelope.data) {
      throw agentBrowserError(this.redactEndpoint(envelope.error ?? stderr))
    }
    return envelope.data.map((step, index) => ({
      ...step,
      ...(step.error ? { error: this.redactEndpoint(step.error) } : {}),
      ...(this.attachedTabs && step.success
        ? { result: normalizeAttachedChromiumTabKeys(commands[index], step.result) }
        : {})
    }))
  }

  private redactEndpoint(text: string): string {
    return 'cdpEndpoint' in this.launch
      ? text.replaceAll(this.launch.cdpEndpoint, '[CDP endpoint]')
      : text
  }

  private async execute<T>(
    command: readonly string[],
    input: string | undefined,
    { timeoutMs = COMMAND_TIMEOUT_MS, signal }: { timeoutMs?: number; signal?: AbortSignal },
    read: (stdout: string) => T
  ): Promise<{ envelope: T; stderr: string }> {
    signal?.throwIfAborted()
    const profilePath = await this.profilePath()
    signal?.throwIfAborted()
    const configPath = await this.configPath()
    signal?.throwIfAborted()
    const attachment = 'cdpEndpoint' in this.launch ? this.launch : undefined
    const args = ['--session', this.sessionName]
    if ('executablePath' in this.launch) {
      // A daemon from an older environment must still launch headless.
      args.push('--profile', profilePath, '--headed', 'false')
      if (this.launch.browserArgs?.length) {
        args.push('--args', this.launch.browserArgs.join('\n'))
      }
    }
    args.push(...command)
    const env = externalChromiumAgentBrowserEnvironment({
      inheritedEnv: process.env,
      launch: this.launch,
      profilePath,
      sessionName: this.sessionName,
      configPath
    })
    const result = await runProcess({
      program: this.agentBrowserPath,
      args,
      input,
      env,
      timeoutMs,
      signal,
      maxOutputBytes: MAX_OUTPUT_BYTES
    })
    signal?.throwIfAborted()
    if (result.timedOut) {
      throw new BrowserError('browser_timeout', 'Browser command timed out.')
    }
    try {
      return { envelope: read(result.stdout), stderr: this.redactEndpoint(result.stderr) }
    } catch {
      const error = attachment ? `exit ${result.code}` : result.stderr.trim()
      const detail = sliceAtCodeUnitLimit(error || `exit ${result.code}`, 1000)
      throw new BrowserError('browser_error', `Browser command failed: ${detail}`)
    }
  }
}
