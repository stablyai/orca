import { StringDecoder } from 'node:string_decoder'
import { isMissingProviderExecutable } from '../../provider-process/provider-executable-missing'
import { mergeCommandEnvironment } from '../../../shared/shell/launch/command-environment'
import type { CommandTemplateBackslash } from '../../../shared/source-control/ai/generation/commit-message-prompt'
import {
  getAgentModelProbeSpec,
  type AgentModelProbeSpec
} from '../../../shared/agent-session/options/model-catalog/agent-model-probe-spec'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import {
  runClaudeBackgroundAttempts,
  type ClaudeBackgroundFailedExit
} from '../../../shared/text-generation/launch/claude-background-run-isolation'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { resolveCodexHomeProcessLockKeyForSpawnEnv } from '../../codex-cli/codex-home-process-lock'
import {
  finalizeModelDiscoveryOutput,
  planModelDiscovery,
  staticModelDiscoveryResult
} from './commit-message-model-discovery-policy'
import {
  MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES,
  SOURCE_CONTROL_GENERATION_TIMEOUT_MS
} from '../execution/source-control-generation-limits'
import { mayStartLastingProcess } from '../execution/lasting-agent-process'
import { runCodexProcessWithHomeLock } from '../execution/source-control-local-generation'
import { resolveGenerationBinary } from '../execution/managed-generation-binary'
import {
  agentHostFailure,
  formatAgentCliFailureMessage
} from '../failures/source-control-agent-failure'
import {
  settleCodexModelListing,
  startCodexModelListDiscovery,
  type CodexModelListDiscovery
} from './codex-model-list-discovery'
import { claudeLoginRenewalDue } from '../../claude-accounts/runtime-auth/claude-login-renewal-due'
import { killSourceControlAgentProcess } from '../execution/source-control-agent-termination'
import type {
  DiscoverCommitMessageModelsResult,
  LocalProcessExecution,
  SpawnedSourceControlAgentProcess,
  SpawnSourceControlAgent
} from '../source-control-text-generation-types'

export type CommitMessageModelDiscoveryLocalOptions = {
  cwd?: string
  wslDistro?: string
}

type DiscoverModelsLocalInput = {
  agentId: TuiAgent
  env: NodeJS.ProcessEnv | undefined
  agentCommandOverride?: string
  options: CommitMessageModelDiscoveryLocalOptions
  backslash: CommandTemplateBackslash
  spawnAgent: SpawnSourceControlAgent
}

function cliNotFoundError(spec: AgentModelProbeSpec): string {
  return `${spec.modelDiscovery?.binary ?? spec.binary} not found on PATH. Install ${spec.label} to discover models.`
}

export async function discoverModelsLocal(
  input: DiscoverModelsLocalInput
): Promise<DiscoverCommitMessageModelsResult> {
  const spec = getAgentModelProbeSpec(input.agentId)
  if (!spec) {
    return { success: false, error: `Agent "${input.agentId}" does not support model discovery.` }
  }
  if (spec.modelSource === 'static' || !spec.modelDiscovery) {
    return staticModelDiscoveryResult(spec)
  }

  const planned = planModelDiscovery(spec, input.agentCommandOverride, input.backslash)
  if (!planned.ok) {
    return { success: false, error: planned.error }
  }
  // Chats and text tasks run Orca's copy of an agent the user hasn't installed (#53831); listing its models must too.
  const resolved = await resolveGenerationBinary({
    agentId: input.agentId,
    agentCommandOverride: input.agentCommandOverride,
    plan: planned.plan,
    target: {
      kind: 'local',
      cwd: input.options.cwd ?? '',
      env: input.env,
      wslDistro: input.options.wslDistro
    },
    // Discovery spawns with useCwdForNative: false and its host cache shares native results
    // across workspaces; resolution must not depend on the workspace either.
    useCwdForNative: false
  })
  const env = mergeCommandEnvironment(
    input.env,
    planned.plan.env,
    input.options.wslDistro ? 'linux' : process.platform
  )
  // A listing that renews the login can exit before saving it; pickers keep their saved list.
  if (
    input.agentId === 'claude' &&
    !input.options.wslDistro &&
    (await claudeLoginRenewalDue(env ?? process.env))
  ) {
    return { success: false, error: 'Claude models are listed again after its sign-in renews.' }
  }
  if (resolved === null) {
    return { success: false, unavailable: { reason: 'cliMissing' }, error: cliNotFoundError(spec) }
  }
  const attempt = await runClaudeBackgroundAttempts({
    agentId: input.agentId,
    run: (strictMcp): ReturnType<typeof discoverModelsOnce> => {
      const rebuilt = strictMcp
        ? planned
        : planModelDiscovery(spec, input.agentCommandOverride, input.backslash, strictMcp)
      return rebuilt.ok
        ? discoverModelsOnce(input, spec, { ...rebuilt.plan, binary: resolved }, env)
        : Promise.resolve({ result: { success: false as const, error: rebuilt.error } })
    },
    failedExit: (outcome) => (outcome.result.success ? undefined : outcome.failedExit)
  })
  return attempt.result
}

async function discoverModelsOnce(
  input: DiscoverModelsLocalInput,
  spec: AgentModelProbeSpec,
  plan: CommitMessagePlan,
  env: NodeJS.ProcessEnv | undefined
): Promise<{ result: DiscoverCommitMessageModelsResult; failedExit?: ClaudeBackgroundFailedExit }> {
  let failedExit: ClaudeBackgroundFailedExit | undefined

  const { binary } = plan
  const couldNotStart = `${spec.label} model discovery could not be started. Check the agent CLI configuration and try again.`
  const startFailure = (error: unknown): DiscoverCommitMessageModelsResult => ({
    success: false,
    ...(isMissingProviderExecutable(error, binary)
      ? { unavailable: { reason: 'cliMissing' as const } }
      : {}),
    error: couldNotStart
  })
  // The app-server answers `model/list` over the stdin it must keep open.
  const appServer = spec.modelDiscovery !== undefined && 'listing' in spec.modelDiscovery
  const startDiscovery = (): LocalProcessExecution<DiscoverCommitMessageModelsResult> => {
    let markProcessClosed!: () => void
    const processClosed = new Promise<void>((resolve) => {
      markProcessClosed = resolve
    })
    const result = new Promise<DiscoverCommitMessageModelsResult>((resolve) => {
      let child: SpawnedSourceControlAgentProcess
      let listing: CodexModelListDiscovery | null = null
      try {
        child = input.spawnAgent({
          binary,
          args: plan.args,
          cwd: input.options.cwd,
          env: input.options.wslDistro ? input.env : env,
          commandEnv: plan.env,
          wslDistro: input.options.wslDistro,
          stdinMode: plan.stdinPayload === null && !appServer ? 'ignore' : 'pipe',
          useCwdForNative: false,
          mayStartLastingProcess: mayStartLastingProcess(input.agentId, 'model-list')
        })
        if (appServer && child.stdin) {
          const stdin = child.stdin
          listing = startCodexModelListDiscovery(stdin)
          stdin.on('error', (error) => listing?.fail(error))
        } else if (plan.stdinPayload !== null) {
          child.stdin?.on?.('error', () => {})
          child.stdin?.end(plan.stdinPayload)
        }
      } catch (error) {
        markProcessClosed()
        console.error('[commit-message] Failed to spawn model discovery:', error)
        resolve(startFailure(error))
        return
      }

      let stdout = ''
      // Count bytes read from both streams; the budget bounds raw input, not retained text.
      let outputBytes = 0
      let stderr = ''
      let outputLimitExceeded = false
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      let terminationComplete: Promise<void> | null = null
      let detachChildListeners = (): void => {}
      const startTermination = (): void => {
        terminationComplete ??= killSourceControlAgentProcess(child)
      }
      const markClosedAfterTermination = (): void => {
        void (terminationComplete ?? Promise.resolve()).then(markProcessClosed)
      }
      const finish = (value: DiscoverCommitMessageModelsResult): void => {
        if (settled) {
          return
        }
        settled = true
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        detachChildListeners()
        // Waiting listing requests have no timers of their own.
        listing?.fail(new Error(`${spec.label} model discovery ended`))
        if (input.agentId !== 'codex') {
          markProcessClosed()
        }
        resolve(value)
      }
      timer = setTimeout(() => {
        startTermination()
        finish({
          success: false,
          error: `${spec.label} model discovery timed out after ${SOURCE_CONTROL_GENERATION_TIMEOUT_MS / 1000}s.`
        })
      }, SOURCE_CONTROL_GENERATION_TIMEOUT_MS)

      const stdoutDecoder = new StringDecoder('utf8')
      const stderrDecoder = new StringDecoder('utf8')
      const onData = (chunk: Buffer, append: (bytes: Buffer) => void): void => {
        outputBytes += chunk.byteLength
        if (outputBytes > MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES) {
          outputLimitExceeded = true
          startTermination()
          finish({ success: false, error: `${spec.label} returned too much model data.` })
          return
        }
        append(chunk)
      }
      const onStdoutData = (chunk: Buffer): void =>
        listing
          ? onData(chunk, () => listing?.receive(chunk))
          : onData(chunk, (bytes) => (stdout += stdoutDecoder.write(bytes)))
      const onStderrData = (chunk: Buffer): void =>
        onData(chunk, (bytes) => (stderr += stderrDecoder.write(bytes)))
      const onError = (error: Error): void => {
        if (!child.pid) {
          markProcessClosed()
        }
        finish({
          success: false,
          ...(isMissingProviderExecutable(error, binary)
            ? { unavailable: { reason: 'cliMissing' as const } }
            : {}),
          error:
            (error as NodeJS.ErrnoException).code === 'ENOENT'
              ? cliNotFoundError(spec)
              : `${spec.label} model discovery failed to start. Check the agent CLI configuration and try again.`
        })
      }
      const onClose = (code: number | null): void => {
        markClosedAfterTermination()
        listing?.fail(new Error(`${spec.label} app-server exited`))
        if (child.outcomeLost) {
          finish({ success: false, ...agentHostFailure(spec.label) })
          return
        }
        stdout += stdoutDecoder.end()
        stderr += stderrDecoder.end()
        if (!settled && !outputLimitExceeded) {
          failedExit = { exitCode: code, stdout, stderr }
        }
        finish(
          outputLimitExceeded
            ? { success: false, error: `${spec.label} returned too much model data.` }
            : listing
              ? listingFailure(code)
              : finalizeModelDiscoveryOutput(spec, stdout, stderr, code)
        )
      }
      const listingFailure = (code: number | null): DiscoverCommitMessageModelsResult => {
        console.error('[commit-message] Model discovery failed:', {
          label: spec.label,
          exitCode: code,
          stderr
        })
        return {
          success: false,
          error: formatAgentCliFailureMessage(spec.label, '', stderr, code)
        }
      }
      if (listing) {
        settleCodexModelListing({
          listing,
          spec,
          child,
          isSettled: () => settled,
          stop: startTermination,
          finish
        })
      }
      child.stdout?.on('data', onStdoutData)
      child.stderr?.on('data', onStderrData)
      if (input.agentId === 'codex') {
        child.once('exit', markClosedAfterTermination)
        child.once('close', markClosedAfterTermination)
      }
      child.on('error', onError)
      child.on('close', onClose)
      detachChildListeners = () => {
        child.stdout?.off?.('data', onStdoutData)
        child.stderr?.off?.('data', onStderrData)
        child.off?.('error', onError)
        child.off?.('close', onClose)
      }
    })
    return { result, processClosed }
  }
  const result = await (input.agentId === 'codex'
    ? runCodexProcessWithHomeLock(
        resolveCodexHomeProcessLockKeyForSpawnEnv(env, input.options.wslDistro, plan.env),
        startDiscovery
      )
    : startDiscovery().result)
  return { result, failedExit }
}
