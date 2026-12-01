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
/** An explicit CLAUDE_CONFIG_DIR is another Claude identity (state file, Keychain item) than the implicit default. */
export type ClaudeRefusalAccount = { folder: string; explicit: boolean }
type Verdict = 'refused' | 'allowed' | 'unknown'

/** `current` turns false once the account is forgotten or Orca quits; check it before starting the child. */
export type ClaudeAccountProbe = (
  host: ClaudeRefusalHost,
  account: ClaudeRefusalAccount,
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
  // Accounts being removed; cleared once the probe that predates removal settles.
  const forgotten = new Set<string>()
  let active = 0
  let disposed = false
  const keyOf = (host: ClaudeRefusalHost, { folder, explicit }: ClaudeRefusalAccount) => {
    const trimmed = folder.replace(/(?<=.)[\\/]+$/, '')
    // Windows names one folder in any case and with either separator.
    const spelled =
      host === 'local' && process.platform === 'win32'
        ? trimmed.toLowerCase().replaceAll('/', '\\')
        : trimmed
    return `${host}\n${explicit ? 'explicit' : 'implicit'}\n${spelled}`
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
    // A refusal stays in force while its re-probe runs, so a known account never fails a launch on expiry.
    const live =
      entry && (deps.now() < entry.expiresAt || (entry.verdict === 'refused' && running.has(key)))
    if (!entry || !live) {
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
    // An inconclusive probe never clears a refusal, whether native chat learned it meanwhile or it is being re-proved.
    if (current()) {
      remember(
        key,
        verdict === 'unknown' && known.get(key)?.verdict === 'refused' ? 'refused' : verdict
      )
    }
  }
  const run = async (
    key: string,
    host: ClaudeRefusalHost,
    account: ClaudeRefusalAccount,
    pluginDir: string
  ) => {
    const current = () => !disposed && !forgotten.has(key)
    // Outside the slot, so a stalled mount stalls only its own account.
    const exists = await deps.folderExists(host, account.folder)
    if (!current() || !exists || !(await takeSlot(key))) {
      settle(key, current, null)
      return
    }
    let output: string | null = null
    try {
      output = current() ? await deps.probe(host, account, pluginDir, current) : null
    } finally {
      // Released only once the child has closed; a started probe is never cancelled.
      releaseSlot()
    }
    settle(key, current, output)
  }

  const forgetKey = async (key: string) => {
    forgotten.add(key)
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
    if (!running.has(key)) {
      forgotten.delete(key)
    }
    known.delete(key)
  }

  return {
    isRefused: (host: ClaudeRefusalHost, account: ClaudeRefusalAccount) =>
      fresh(keyOf(host, account)) === 'refused',
    /** This host's refused folders, as the store keys them; a wrapper cannot tell the identities apart. */
    refusedFolders: (host: ClaudeRefusalHost): string[] => [
      ...new Set(
        [...known.keys()]
          .filter((key) => key.startsWith(`${host}\n`) && fresh(key) === 'refused')
          .map((key) => key.slice(key.indexOf('\n', host.length + 1) + 1))
      )
    ],
    recordRefused: (host: ClaudeRefusalHost, account: ClaudeRefusalAccount) =>
      remember(keyOf(host, account), 'refused'),
    /** Fire-and-forget; one probe per account at a time, and launches never wait for it. */
    ensureProbed: (host: ClaudeRefusalHost, account: ClaudeRefusalAccount, pluginDir: string) => {
      const key = keyOf(host, account)
      if (disposed || fresh(key) !== undefined || running.has(key)) {
        return
      }
      const probe = run(key, host, account, pluginDir)
        .catch(() => {
          if (known.get(key)?.verdict !== 'refused') {
            remember(key, 'unknown')
          }
        })
        .finally(() => {
          running.delete(key)
          forgotten.delete(key)
        })
      running.set(key, probe)
    },
    /** Before an account folder is deleted, so a probe cannot recreate it. */
    forget: async (host: ClaudeRefusalHost, folder: string) => {
      await Promise.all(
        [true, false].map((explicit) => forgetKey(keyOf(host, { folder, explicit })))
      )
    },
    /** On committed quit: queued probes never start; started ones finish on their own timeout. */
    dispose: () => {
      disposed = true
      queued.forEach((start) => start(false))
      queued.clear()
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
  'f=$1; p=$2; e=$3; shift 3; [ -d "$f" ] || exit 3; command -v timeout >/dev/null || exit 4; if [ "$e" = 1 ]; then export CLAUDE_CONFIG_DIR="$f"; else unset CLAUDE_CONFIG_DIR; fi; exec timeout -k 2 10 claude --plugin-dir "$p" --print "$@"'

async function probeClaudeAccount(
  host: ClaudeRefusalHost,
  { folder, explicit }: ClaudeRefusalAccount,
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
      args: [folder, pluginDir, explicit ? '1' : '0', ...claudeBackgroundArgs()],
      distro: host.slice('wsl:'.length),
      loginPath: 'preferred',
      timeoutMs: PROBE_TIMEOUT_MS
    })
    // 124/137: the guest `timeout` stopped Claude, so its output is partial.
    return result.timedOut || [3, 4, 124, 137].includes(result.code ?? -1)
      ? null
      : `${result.stdout}\n${result.stderr}`
  }
  const program = await hostClaudeBinary()
  if (!program) {
    return null
  }
  const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: folder }
  delete env.CLAUDE_CODE_PLUGIN_DIRS
  // Naming the default folder changes Claude's identity (state file, Keychain item), so match the pane.
  if (!explicit) {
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
