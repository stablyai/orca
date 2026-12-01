import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { runProcess } from '@orca/process-host'
import { claudeBackgroundArgs } from '../../../shared/text-generation/launch/claude-background-run-isolation'
import { withCliRuntimeOnPathAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { resolveAgentCommandAsync, WINDOWS_ONLY_AGENT_CLI_DIR } from '../../codex-cli/command'
import { runWslProcess } from '../../wsl/execution/wsl-runner'

/** Re-probe org-managed sideload refusals periodically so policy re-enablement recovers without restart. */
export const CLAUDE_MANAGED_REFUSAL_TTL_MS = 5 * 60 * 1_000

// Lists every refused item, e.g. `--plugin-dir, --agents, plugins (initialize request), CLAUDE_CODE_PLUGIN_DIRS are`.
const SIDELOAD_ITEM = String.raw`(?:--[a-z][a-z0-9-]*|[A-Z][A-Z0-9_]+|[a-z]+ \([a-z ]+\))`
export const MANAGED_SIDELOAD_REFUSAL = new RegExp(
  String.raw`(?<![\w-])((?:${SIDELOAD_ITEM}, )*${SIDELOAD_ITEM}) (?:is|are) disabled by your organization's managed settings \(disableSideloadFlags\)`
)

const UNKNOWN_TTL_MS = 30_000
const MAX_REMEMBERED = 64
const MAX_RUNNING = 2
const PROBE_TIMEOUT_MS = 15_000
// `claude --print` with no prompt exits here once settings (and their refusals) have loaded.
const NO_INPUT = /input must be provided/i

/** `local`, or `wsl:<distro name>` with the default distro resolved to its name. */
export type ClaudeRefusalHost = string
type Verdict = 'refused' | 'allowed' | 'unknown'

export type ClaudeAccountProbe = (
  host: ClaudeRefusalHost,
  folder: string,
  pluginDir: string
) => Promise<string | null>

export function createClaudeAccountRefusals(deps: {
  probe: ClaudeAccountProbe
  folderExists: (host: ClaudeRefusalHost, folder: string) => Promise<boolean>
  now: () => number
}) {
  const known = new Map<string, { verdict: Verdict; expiresAt: number }>()
  const running = new Map<string, Promise<void>>()
  const queued = new Map<string, (started: boolean) => void>()
  let active = 0
  const keyOf = (host: ClaudeRefusalHost, folder: string) => {
    const trimmed = folder.replace(/(?<=.)[\\/]+$/, '')
    // Windows names one folder in any case.
    return `${host}\n${host === 'local' && process.platform === 'win32' ? trimmed.toLowerCase() : trimmed}`
  }
  const remember = (key: string, verdict: Verdict) => {
    known.delete(key)
    const ttl = verdict === 'unknown' ? UNKNOWN_TTL_MS : CLAUDE_MANAGED_REFUSAL_TTL_MS
    known.set(key, { verdict, expiresAt: deps.now() + ttl })
    for (const oldest of known.keys()) {
      if (known.size <= MAX_REMEMBERED) {
        break
      }
      known.delete(oldest)
    }
  }
  const fresh = (key: string) => {
    const entry = known.get(key)
    return entry && deps.now() < entry.expiresAt ? entry.verdict : undefined
  }
  // Resolves false when forget() drops the probe before it started.
  const takeSlot = (key: string) => {
    if (active < MAX_RUNNING) {
      active += 1
      return Promise.resolve(true)
    }
    return new Promise<boolean>((resolve) => queued.set(key, resolve))
  }
  const releaseSlot = () => {
    active -= 1
    const next = queued.entries().next().value
    if (next) {
      queued.delete(next[0])
      active += 1
      next[1](true)
    }
  }
  const run = async (key: string, host: ClaudeRefusalHost, folder: string, pluginDir: string) => {
    // Outside the slot, so a stalled mount stalls only its own account.
    if (!(await deps.folderExists(host, folder))) {
      remember(key, 'unknown')
      return
    }
    if (!(await takeSlot(key))) {
      return
    }
    let output: string | null = null
    try {
      output = await deps.probe(host, folder, pluginDir)
    } finally {
      // Released only once the child has closed; a started probe is never cancelled.
      releaseSlot()
    }
    remember(
      key,
      output === null
        ? 'unknown'
        : MANAGED_SIDELOAD_REFUSAL.test(output)
          ? 'refused'
          : NO_INPUT.test(output)
            ? 'allowed'
            : 'unknown'
    )
  }

  return {
    isRefused: (host: ClaudeRefusalHost, folder: string) =>
      fresh(keyOf(host, folder)) === 'refused',
    /** This host's refused folders, as the store keys them. */
    refusedFolders: (host: ClaudeRefusalHost): string[] =>
      [...known.keys()]
        .filter((key) => key.startsWith(`${host}\n`) && fresh(key) === 'refused')
        .map((key) => key.slice(host.length + 1)),
    recordRefused: (host: ClaudeRefusalHost, folder: string) =>
      remember(keyOf(host, folder), 'refused'),
    /** Fire-and-forget; one probe per account at a time, and launches never wait for it. */
    ensureProbed: (host: ClaudeRefusalHost, folder: string, pluginDir: string) => {
      const key = keyOf(host, folder)
      if (fresh(key) !== undefined || running.has(key)) {
        return
      }
      const probe = run(key, host, folder, pluginDir)
        .catch(() => remember(key, 'unknown'))
        .finally(() => running.delete(key))
      running.set(key, probe)
    },
    /** Before an account folder is deleted, so a probe cannot recreate it. */
    forget: async (host: ClaudeRefusalHost, folder: string) => {
      const key = keyOf(host, folder)
      queued.get(key)?.(false)
      queued.delete(key)
      const probe = running.get(key)
      if (probe) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          probe,
          new Promise((resolve) => (timer = setTimeout(resolve, PROBE_TIMEOUT_MS)))
        ])
        clearTimeout(timer)
      }
      known.delete(key)
    }
  }
}

export type ClaudeAccountRefusals = ReturnType<typeof createClaudeAccountRefusals>

let claudeBinary: Promise<string | null> | undefined
// One lookup per run; a missing CLI is looked up again once its unknown verdict expires.
async function hostClaudeBinary(): Promise<string | null> {
  claudeBinary ??= resolveAgentCommandAsync('claude').then(
    (command) =>
      isAbsolute(command) && !command.startsWith(WINDOWS_ONLY_AGENT_CLI_DIR) ? command : null,
    () => null
  )
  const command = await claudeBinary
  if (command === null) {
    claudeBinary = undefined
  }
  return command
}

// Exit 3: no such folder; 4: no `timeout` to bound the guest CLI.
const WSL_PROBE_SCRIPT =
  'f=$1; p=$2; shift 2; [ -d "$f" ] || exit 3; command -v timeout >/dev/null || exit 4; export CLAUDE_CONFIG_DIR="$f"; exec timeout -k 2 10 claude --plugin-dir "$p" --print "$@"'

async function probeClaudeAccount(
  host: ClaudeRefusalHost,
  folder: string,
  pluginDir: string
): Promise<string | null> {
  const args = ['--plugin-dir', pluginDir, '--print', ...claudeBackgroundArgs()]
  if (host.startsWith('wsl:')) {
    const result = await runWslProcess({
      script: WSL_PROBE_SCRIPT,
      args: [folder, pluginDir, ...claudeBackgroundArgs()],
      distro: host.slice('wsl:'.length),
      loginPath: 'preferred',
      timeoutMs: PROBE_TIMEOUT_MS
    })
    return result.code === 3 || result.code === 4 ? null : `${result.stdout}\n${result.stderr}`
  }
  const program = await hostClaudeBinary()
  if (!program) {
    return null
  }
  const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: folder }
  delete env.CLAUDE_CODE_PLUGIN_DIRS
  const result = await runProcess({
    program,
    args,
    cwd: homedir(),
    env: await withCliRuntimeOnPathAsync(program, env),
    terminationBarrier: true,
    timeoutMs: PROBE_TIMEOUT_MS
  })
  return result.timedOut ? null : `${result.stdout}\n${result.stderr}`
}

export const claudeAccountRefusals = createClaudeAccountRefusals({
  probe: probeClaudeAccount,
  // WSL checks inside the guest, in the probe's own bounded run.
  folderExists: (host, folder) =>
    host === 'local'
      ? access(folder).then(
          () => true,
          () => false
        )
      : Promise.resolve(true),
  now: () => performance.now()
})
