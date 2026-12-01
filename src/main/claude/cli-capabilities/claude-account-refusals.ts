import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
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

/** `current` turns false once the account is forgotten; check it before starting the child. */
export type ClaudeAccountProbe = (
  host: ClaudeRefusalHost,
  folder: string,
  pluginDir: string,
  current: () => boolean
) => Promise<string | null>

export function createClaudeAccountRefusals(deps: {
  probe: ClaudeAccountProbe
  folderExists: (host: ClaudeRefusalHost, folder: string) => Promise<boolean>
  now: () => number
}) {
  const known = new Map<string, { verdict: Verdict; expiresAt: number }>()
  const running = new Map<string, Promise<void>>()
  const queued = new Map<string, (started: boolean) => void>()
  const forgotten = new Map<string, number>()
  let active = 0
  const keyOf = (host: ClaudeRefusalHost, folder: string) => {
    const trimmed = folder.replace(/(?<=.)[\\/]+$/, '')
    // Windows names one folder in any case and with either separator.
    return `${host}\n${host === 'local' && process.platform === 'win32' ? trimmed.toLowerCase().replaceAll('/', '\\') : trimmed}`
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
    if (!entry || deps.now() >= entry.expiresAt) {
      return undefined
    }
    // Reads keep an account in use from eviction.
    known.delete(key)
    known.set(key, entry)
    return entry.verdict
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
  const settle = (key: string, current: () => boolean, output: string | null) => {
    const verdict =
      output === null
        ? 'unknown'
        : MANAGED_SIDELOAD_REFUSAL.test(output)
          ? 'refused'
          : NO_INPUT.test(output)
            ? 'allowed'
            : 'unknown'
    // An inconclusive probe must not clear a refusal native chat learned meanwhile.
    if (current() && !(verdict === 'unknown' && fresh(key) === 'refused')) {
      remember(key, verdict)
    }
  }
  const run = async (key: string, host: ClaudeRefusalHost, folder: string, pluginDir: string) => {
    const generation = forgotten.get(key)
    const current = () => forgotten.get(key) === generation
    // Outside the slot, so a stalled mount stalls only its own account.
    const exists = await deps.folderExists(host, folder)
    if (!current() || !exists || !(await takeSlot(key))) {
      settle(key, current, null)
      return
    }
    let output: string | null = null
    try {
      output = current() ? await deps.probe(host, folder, pluginDir, current) : null
    } finally {
      // Released only once the child has closed; a started probe is never cancelled.
      releaseSlot()
    }
    settle(key, current, output)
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
        .catch(() => {
          if (fresh(key) !== 'refused') {
            remember(key, 'unknown')
          }
        })
        .finally(() => running.delete(key))
      running.set(key, probe)
    },
    /** Before an account folder is deleted, so a probe cannot recreate it. */
    forget: async (host: ClaudeRefusalHost, folder: string) => {
      const key = keyOf(host, folder)
      forgotten.set(key, (forgotten.get(key) ?? 0) + 1)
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

let claudeBinary: { command: Promise<string | null>; expiresAt: number } | undefined
// Shared by every account on this host; re-resolved on the verdicts' TTLs so installs and removals are seen.
function hostClaudeBinary(): Promise<string | null> {
  if (!claudeBinary || performance.now() >= claudeBinary.expiresAt) {
    const command = resolveAgentCommandAsync('claude').then(
      (resolved) =>
        isAbsolute(resolved) && !resolved.startsWith(WINDOWS_ONLY_AGENT_CLI_DIR) ? resolved : null,
      () => null
    )
    const entry = { command, expiresAt: Infinity }
    claudeBinary = entry
    void command.then((found) => {
      entry.expiresAt = performance.now() + (found ? CLAUDE_MANAGED_REFUSAL_TTL_MS : UNKNOWN_TTL_MS)
    })
  }
  return claudeBinary.command
}

// Exit 3: no such folder; 4: no `timeout` to bound the guest CLI.
const WSL_PROBE_SCRIPT =
  'f=$1; p=$2; shift 2; [ -d "$f" ] || exit 3; command -v timeout >/dev/null || exit 4; [ "$f" = "$HOME/.claude" ] && unset CLAUDE_CONFIG_DIR || export CLAUDE_CONFIG_DIR="$f"; exec timeout -k 2 10 claude --plugin-dir "$p" --print "$@"'

async function probeClaudeAccount(
  host: ClaudeRefusalHost,
  folder: string,
  pluginDir: string,
  current: () => boolean
): Promise<string | null> {
  const args = ['--plugin-dir', pluginDir, '--print', ...claudeBackgroundArgs()]
  if (host.startsWith('wsl:')) {
    if (!current()) {
      return null
    }
    const result = await runWslProcess({
      script: WSL_PROBE_SCRIPT,
      args: [folder, pluginDir, ...claudeBackgroundArgs()],
      distro: host.slice('wsl:'.length),
      loginPath: 'preferred',
      timeoutMs: PROBE_TIMEOUT_MS
    })
    return result.timedOut || result.code === 3 || result.code === 4
      ? null
      : `${result.stdout}\n${result.stderr}`
  }
  const program = await hostClaudeBinary()
  if (!program) {
    return null
  }
  const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: folder }
  delete env.CLAUDE_CODE_PLUGIN_DIRS
  // The default folder is a different identity (state file, Keychain item) once named explicitly.
  if (samePath(folder, join(homedir(), '.claude'))) {
    delete env.CLAUDE_CONFIG_DIR
  }
  const childEnv = await withCliRuntimeOnPathAsync(program, env)
  if (!current()) {
    return null
  }
  const result = await runProcess({
    program,
    args,
    cwd: homedir(),
    env: childEnv,
    terminationBarrier: true,
    timeoutMs: PROBE_TIMEOUT_MS
  })
  return result.timedOut ? null : `${result.stdout}\n${result.stderr}`
}

function samePath(a: string, b: string): boolean {
  const [left, right] = [resolve(a), resolve(b)]
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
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
