import { stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { runProcess } from '@orca/process-host'
import { resolveSelectedLocalCommand } from '../../../command-path/command-path-resolver'
import { runWslProcess, type WslResult, type WslSpec } from '../../../wsl/execution/wsl-runner'
import { translateUncArgForWsl } from './wsl-path-translation'
import { wslGuestShellPaths } from '../../../wsl/filesystem/wsl-guest-drive-path'
import { acquireGitAdmission } from '../admission/git-subprocess-admission'
import { nonInteractiveGitEnv } from '../git-environment/git-process-env'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import { isWslDirectGitReadCommand } from '#shared/git/commands/git-command-classification'
import {
  classifyLineEndingSample,
  forgetLineEndingSample,
  getWslWindowsCheckoutState,
  isFresh,
  isWslWindowsCheckoutCandidate,
  LINE_ENDING_SAMPLE_LIMIT,
  LINE_ENDING_SCAN_LIMIT,
  parseHostAutocrlf,
  recordHostAutocrlf,
  recordLineEndingSample,
  writesAnotherCheckout,
  wslWindowsCheckoutKey,
  type HostAutocrlfAnswer,
  type LineEndingSampleAnswer
} from './wsl-windows-checkout-git-config'

const HOST_PROBE_TIMEOUT_MS = 5_000
const SAMPLE_PROBE_TIMEOUT_MS = 15_000
const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 10 * 60_000
// Probes may run from unverified dirs; a tracked bare repo's config must never be read.
const HOST_CONFIG_ARGS = [
  '-c',
  'safe.bareRepository=explicit',
  'config',
  '--show-origin',
  '--get-regexp',
  '^core\\.(autocrlf|eol)$'
]
// Exit 3 preserves rev-parse failure; cap scanned entries even when no sample lines match.
export const SAMPLE_SCRIPT = [
  // Git < 2.38 answers `false` with exit 0 inside a bare repo.
  '[ "$(git -C "$1" -c safe.bareRepository=explicit rev-parse --is-inside-work-tree)" = "true" ] || exit 3',
  "tab=$(printf '\\t')",
  'git -c safe.bareRepository=explicit -C "$1" ls-files --eol | head -n "$3" | grep "^i/lf  *w/[a-z]*  *attr/ *$tab" | head -n "$2"'
].join('\n')

/** The checkout becomes `$1` in the guest, ahead of the two limits, so a drive resolves under its own mount. */
function sampleScript(cwd: string): string {
  const { prelude, words } = wslGuestShellPaths([translateUncArgForWsl(cwd)], 1)
  return `${prelude}set -- ${words[0]} "$@"\n${SAMPLE_SCRIPT}`
}

export type HostGitResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export type WslWindowsCheckoutProbeDeps = {
  platform?: NodeJS.Platform
  now?: () => number
  runHostGit?: (cwd: string, args: string[]) => Promise<HostGitResult>
  runWsl?: (spec: WslSpec) => Promise<WslResult>
  checkoutIdentity?: (cwd: string) => Promise<string | null>
  admit?: typeof acquireGitAdmission
}

type ProbeOptions = { cwd: string; wslDistro: string; tier?: GitAdmissionTier }
type Stage = 'host' | 'sample'

type ProbeQueue = { grantedAt: number; queueWaitMs: number }
type PendingProbe = { work: Promise<void>; queue: ProbeQueue }
const pending = new Map<string, PendingProbe>()
const failures = new Map<string, { count: number; retryAfter: number }>()

function isNotARepository(stderr: string): boolean {
  return /not a git repository/i.test(stderr)
}

async function defaultRunHostGit(cwd: string, args: string[]): Promise<HostGitResult> {
  const env = nonInteractiveGitEnv(process.env)
  const result = await runProcess({
    program: await resolveSelectedLocalCommand('git', { env, cwd }),
    args: ['-C', cwd, ...args],
    env,
    timeoutMs: HOST_PROBE_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024
  })
  return {
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut
  }
}

/** Changes when the checkout is deleted and re-cloned at the same path. */
async function defaultCheckoutIdentity(cwd: string): Promise<string | null> {
  try {
    const marker = await stat(win32.join(cwd, '.git'), { bigint: true })
    return `${marker.ino}:${marker.birthtimeNs}`
  } catch {
    return null
  }
}

function rememberFailure(key: string, now: number): void {
  const count = (failures.get(key)?.count ?? 0) + 1
  failures.set(key, {
    count,
    retryAfter: now + Math.min(RETRY_BASE_MS * 2 ** (count - 1), RETRY_MAX_MS)
  })
}

async function admitted<T>(
  deps: WslWindowsCheckoutProbeDeps,
  request: { args: string[]; cwd: string; wslDistro?: string; tier?: GitAdmissionTier },
  queue: ProbeQueue,
  work: () => Promise<T>
): Promise<T> {
  // Queue cold probes behind Git admission rather than spawning every checkout at once.
  const grant = await (deps.admit ?? acquireGitAdmission)(request)
  try {
    // Admission reports a duration only. A join during its promise continuation can count that delay.
    queue.grantedAt = performance.now()
    queue.queueWaitMs = grant.queueWaitMs
    return await work()
  } finally {
    grant.release()
  }
}

async function probeHost(
  key: string,
  options: ProbeOptions,
  deps: WslWindowsCheckoutProbeDeps,
  queue: ProbeQueue
): Promise<void> {
  const now = deps.now ?? Date.now
  const result = await admitted(
    deps,
    { args: HOST_CONFIG_ARGS, cwd: options.cwd, tier: options.tier },
    queue,
    () => (deps.runHostGit ?? defaultRunHostGit)(options.cwd, HOST_CONFIG_ARGS)
  ).catch(() => null)
  let answer: HostAutocrlfAnswer | null = null
  if (result && !result.timedOut) {
    // Exit 1 is `--get-regexp` finding no value: autocrlf unset, which is a settled answer.
    if (result.code === 0 || (result.code === 1 && result.stderr.trim() === '')) {
      answer = parseHostAutocrlf(result.stdout)
    } else if (isNotARepository(result.stderr)) {
      answer = 'not-repo'
    }
  }
  if (answer === null) {
    // Missing host Git, dubious ownership and timeouts leave ownership unknown.
    rememberFailure(`host\0${key}`, now())
    return
  }
  failures.delete(`host\0${key}`)
  recordHostAutocrlf(key, answer, now())
}

async function probeSample(
  key: string,
  options: ProbeOptions,
  deps: WslWindowsCheckoutProbeDeps,
  queue: ProbeQueue
): Promise<void> {
  const now = deps.now ?? Date.now
  const identity = await (deps.checkoutIdentity ?? defaultCheckoutIdentity)(options.cwd)
  const result = await admitted(
    deps,
    {
      args: ['ls-files', '--eol'],
      cwd: options.cwd,
      wslDistro: options.wslDistro,
      tier: options.tier
    },
    queue,
    () =>
      (deps.runWsl ?? runWslProcess)({
        distro: options.wslDistro,
        script: sampleScript(options.cwd),
        args: [String(LINE_ENDING_SAMPLE_LIMIT), String(LINE_ENDING_SCAN_LIMIT)],
        loginPath: 'preferred',
        timeoutMs: SAMPLE_PROBE_TIMEOUT_MS,
        maxOutputBytes: 1024 * 1024
      })
  ).catch(() => null)
  let answer: LineEndingSampleAnswer | null = null
  if (result && !result.timedOut) {
    if (result.code === 0) {
      answer = classifyLineEndingSample(result.stdout, result.outputTruncated === true)
    } else if (result.code === 3 && isNotARepository(result.stderr)) {
      answer = 'not-windows'
    }
  }
  if (answer === null) {
    rememberFailure(`sample\0${key}`, now())
    return
  }
  failures.delete(`sample\0${key}`)
  recordLineEndingSample(key, answer, identity, now())
}

function runStage(
  stage: Stage,
  key: string,
  options: ProbeOptions,
  deps: WslWindowsCheckoutProbeDeps
): PendingProbe | null {
  const pendingKey = `${stage}\0${key}`
  const running = pending.get(pendingKey)
  if (running) {
    return running
  }
  const failure = failures.get(pendingKey)
  if (failure && failure.retryAfter > (deps.now ?? Date.now)()) {
    return null
  }
  const queue = { grantedAt: 0, queueWaitMs: 0 }
  const work = (stage === 'host' ? probeHost : probeSample)(key, options, deps, queue).finally(() =>
    pending.delete(pendingKey)
  )
  const probe = { work, queue }
  pending.set(pendingKey, probe)
  return probe
}

function waitUnlessAborted(work: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) {
    return work
  }
  // Aborting a command stops only its wait; shared probes serve later callers.
  return new Promise<void>((resolve) => {
    const done = (): void => {
      signal.removeEventListener('abort', done)
      resolve()
    }
    if (signal.aborted) {
      resolve()
      return
    }
    signal.addEventListener('abort', done, { once: true })
    void work.then(done)
  })
}

async function settle(
  args: readonly string[],
  key: string,
  options: ProbeOptions,
  signal: AbortSignal | undefined,
  deps: WslWindowsCheckoutProbeDeps,
  observeQueueWait?: (ms: number) => void
): Promise<void> {
  const now = deps.now ?? Date.now
  const isRead = isWslDirectGitReadCommand(args)
  if (!isRead && writesAnotherCheckout(args)) {
    return
  }
  const waitForStage = async (stage: Stage): Promise<void> => {
    const joinedAt = performance.now()
    const probe = runStage(stage, key, options, deps)
    if (!probe) {
      return
    }
    await waitUnlessAborted(probe.work, signal)
    // A shared probe can already be queued or running when this caller joins.
    const { grantedAt, queueWaitMs } = probe.queue
    if (!signal?.aborted && grantedAt > joinedAt && queueWaitMs > 0) {
      observeQueueWait?.(Math.min(queueWaitMs, grantedAt - joinedAt))
    }
  }
  let state = getWslWindowsCheckoutState(key)
  if (!state?.host || (!isRead && !isFresh(state.host, now()))) {
    await waitForStage('host')
  } else if (!isFresh(state.host, now())) {
    void runStage('host', key, options, deps)
  }
  state = getWslWindowsCheckoutState(key)
  if (state?.host?.value !== 'true') {
    return
  }
  if (isRead) {
    // Reads need no sample wait; refresh evidence for later writes in the background.
    if (!isFresh(state.sample, now())) {
      void runStage('sample', key, options, deps)
    }
    return
  }
  const identityOf = deps.checkoutIdentity ?? defaultCheckoutIdentity
  const identity = await identityOf(options.cwd)
  if (state.sample && identity !== state.sample.identity) {
    forgetLineEndingSample(key)
  }
  if (!isFresh(getWslWindowsCheckoutState(key)?.sample, now())) {
    await waitForStage('sample')
    // Why: a joined sample may have started before the checkout was replaced at this path.
    if (getWslWindowsCheckoutState(key)?.sample?.identity !== (await identityOf(options.cwd))) {
      forgetLineEndingSample(key)
    }
  }
}

/** Never rejects; unresolved ownership falls back to conservative config, null means no applicable command. */
export function pendingWslWindowsCheckoutGitConfig(
  args: readonly string[],
  options: {
    cwd: string
    wslDistro?: string
    signal?: AbortSignal
    admissionTier?: GitAdmissionTier
    observeQueueWait?: (ms: number) => void
  },
  deps: WslWindowsCheckoutProbeDeps = {}
): Promise<void> | null {
  const { cwd, wslDistro } = options
  if (
    !isWslWindowsCheckoutCandidate(cwd, wslDistro, deps.platform ?? process.platform) ||
    !wslDistro
  ) {
    return null
  }
  return settle(
    args,
    wslWindowsCheckoutKey(cwd, wslDistro),
    { cwd, wslDistro, tier: options.admissionTier },
    options.signal,
    deps,
    options.observeQueueWait
  )
}
