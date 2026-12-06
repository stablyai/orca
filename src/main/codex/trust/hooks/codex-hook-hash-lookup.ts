import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import {
  resolveCodexCommand,
  resolveCodexCommandAsync,
  resolveCodexCommandForSpawn
} from '../../../codex-cli/command'
import { getManagedScriptPath } from '../../hooks/definitions/codex-hook-definition'
import { buildCodexHookCommand as getManagedCommand } from '../../hooks/definitions/codex-hook-command-form'
import {
  deriveCodexHookHashes,
  fingerprintCodexSync,
  probeCodexVersion,
  sweepStaleCodexScratchHomes,
  type CodexHookAnswer,
  type CodexHookHashes
} from './codex-hook-trust-derivation'
import {
  memoizeCodexHookAnswerAsync,
  readEveryMemoizedCodexHookHashes,
  readEveryMemoizedCodexHookHashesAsync,
  readMemoizedCodexHookAnswer,
  readMemoizedCodexHookAnswerSync,
  readMemoizedVersionAnswer
} from './codex-hook-trust-memo'
import {
  clearCodexHookAnswerStore,
  CODEX_ANSWER_AWAITED,
  codexNotFoundAnswer as codexNotFound,
  getLatestCodexHookAnswerForPath,
  getStoredCodexHookAnswer,
  listAnsweredCodexHookHashes,
  markLatestCodexHookAnswerForPath,
  pickContendedCodexHookAnswer,
  readCurrentCodexHookAnswer as readCurrentAnswer,
  resolveStableCodexFingerprint as resolveStableFingerprint,
  storeCodexHookAnswer as storeAnswer,
  type KnownCodexHookAnswer as KnownAnswer
} from './codex-hook-answer-store'

export { CODEX_ANSWER_AWAITED }

// Cold hash derivation must not delay launches beyond this bound.
export const CODEX_HOOK_LAUNCH_WAIT_MS = 3_000
// Retry boot-time failures without requiring an app restart.
const PENDING_RETRY_MS = 60_000

const derivations = new Map<string, Promise<CodexHookAnswer>>()
// Settles as soon as an answer is published, before advisory refusal persistence completes.
const derivationAnswers = new Map<string, Promise<CodexHookAnswer>>()
// Only app main may spawn Codex after PATH hydration; other callers read the memo.
let appPathReady: Promise<unknown> | null = null

/** App main only; pathReady must settle without rejecting. */
export function startCodexHookHashLookup(
  pathReady: Promise<unknown>,
  maintenanceReady: Promise<unknown> = pathReady
): void {
  appPathReady = pathReady
  void maintenanceReady.then(() => sweepStaleCodexScratchHomes())
}

/** Reuse known answers or query Codex in app main, deduplicated per binary. */
export async function lookupCodexHookAnswer(
  codexPath: string,
  command: string,
  zeroWait = false,
  waitForMemo = true
): Promise<CodexHookAnswer> {
  // A warm answer must still be able to beat the existing zero-wait timer.
  let fingerprint: string | null
  if (zeroWait) {
    fingerprint = fingerprintCodexSync(codexPath)
  } else {
    const stable = await resolveStableFingerprint(codexPath)
    if (stable.contended) {
      return pickContendedCodexHookAnswer(stable.latest, command, CODEX_ANSWER_AWAITED)
    }
    fingerprint = stable.fingerprint
  }
  if (fingerprint === null) {
    // Do not cache absence: PATH hydration or an install may make the binary available.
    return codexNotFound(codexPath)
  }
  const known = getStoredCodexHookAnswer(codexPath, fingerprint)
  if (
    known?.fingerprint === fingerprint &&
    known.command === command &&
    (known.retryAt ?? Infinity) > Date.now()
  ) {
    markLatestCodexHookAnswerForPath(codexPath, known)
    return known.answer
  }
  if (!appPathReady) {
    const answer = zeroWait
      ? readMemoizedCodexHookAnswerSync(codexPath, command, fingerprint)
      : await readMemoizedCodexHookAnswer(codexPath, command, fingerprint)
    return answer ?? { kind: 'pending', failure: 'Orca has not asked Codex yet' }
  }
  return startDerivation(codexPath, command, fingerprint, waitForMemo)
}

function startDerivation(
  codexPath: string,
  command: string,
  fingerprint: string,
  waitForMemo: boolean
): Promise<CodexHookAnswer> {
  let run = derivations.get(fingerprint)
  let ready = derivationAnswers.get(fingerprint)
  if (!run || !ready) {
    const answerReady = Promise.withResolvers<CodexHookAnswer>()
    ready = answerReady.promise
    derivationAnswers.set(fingerprint, ready)
    run = askCodexForHookHashes(codexPath, command, fingerprint, answerReady.resolve).finally(
      () => {
        if (derivations.get(fingerprint) === run) {
          derivations.delete(fingerprint)
        }
        if (derivationAnswers.get(fingerprint) === ready) {
          derivationAnswers.delete(fingerprint)
        }
      }
    )
    derivations.set(fingerprint, run)
  }
  return waitForMemo ? run : ready
}

async function askCodexForHookHashes(
  codexPath: string,
  command: string,
  fingerprint: string,
  onAnswer: (answer: CodexHookAnswer) => void
): Promise<CodexHookAnswer> {
  let answer: CodexHookAnswer
  try {
    // Shim bytes can stay unchanged when the underlying Codex updates.
    const codexVersion = await probeCodexVersion(codexPath)
    answer = codexVersion
      ? ((await readMemoizedVersionAnswer(codexVersion, command)) ??
        (await deriveCodexHookHashes(codexPath, command, codexVersion)))
      : { kind: 'pending', failure: `${codexPath} did not report its version` }
  } catch (error) {
    answer = { kind: 'pending', failure: error instanceof Error ? error.message : String(error) }
  }
  if (answer.kind === 'pending') {
    // Throttle repeated failures while allowing boot-time PATH issues to recover.
    const known: KnownAnswer = {
      fingerprint,
      command,
      answer,
      retryAt: Date.now() + PENDING_RETRY_MS
    }
    storeAnswer(codexPath, known, true)
    onAnswer(answer)
    return answer
  }
  if (answer.kind === 'refused') {
    // Publish refusals before memo persistence so a slow memo write cannot make launch install stopgap hashes.
    storeAnswer(codexPath, { fingerprint, command, answer }, true)
    onAnswer(answer)
    await memoizeCodexHookAnswerAsync(codexPath, fingerprint, command, answer)
    return answer
  }
  // Persist hashes before exposing them so a crash after install never strands unrecognized approvals.
  await memoizeCodexHookAnswerAsync(codexPath, fingerprint, command, answer)
  const known: KnownAnswer = { fingerprint, command, answer }
  storeAnswer(codexPath, known, false)
  const answerToDeliver = await resolvePersistedHashAnswer(codexPath, command, known)
  onAnswer(answerToDeliver)
  return answerToDeliver
}

async function resolvePersistedHashAnswer(
  codexPath: string,
  command: string,
  known: KnownAnswer
): Promise<CodexHookAnswer> {
  const {
    fingerprint: currentFingerprint,
    latest,
    contended
  } = await resolveStableFingerprint(codexPath)
  if (contended) {
    return pickContendedCodexHookAnswer(latest, command, CODEX_ANSWER_AWAITED)
  }
  if (currentFingerprint === known.fingerprint) {
    markLatestCodexHookAnswerForPath(codexPath, known)
    return known.answer
  }
  if (currentFingerprint === null) {
    return codexNotFound(codexPath)
  }
  return readCurrentAnswer(codexPath, command, currentFingerprint) ?? CODEX_ANSWER_AWAITED
}

/** The Codex on the same hydrated PATH that panes use; off the event loop on Windows. */
export async function resolveAppCodexPath(): Promise<string> {
  await appPathReady
  return resolveCodexCommandForSpawn()
}

/** Query the Codex on PATH only in app main; pass a path from resolveAppCodexPath to skip re-resolving it. */
export async function resolveCodexHookAnswer(
  codexPath?: string,
  zeroWait = false,
  waitForMemo = true
): Promise<CodexHookAnswer> {
  // Resolve the same hydrated PATH that panes use.
  await appPathReady
  return lookupCodexHookAnswer(
    codexPath ?? (zeroWait ? resolveCodexCommand() : await resolveCodexCommandForHookLookup()),
    getManagedCommand(getManagedScriptPath()),
    zeroWait,
    waitForMemo
  )
}

function resolveCodexCommandForHookLookup(): Promise<string> {
  // Keep orcad's cached Windows-copy verdict when native WSL discovery misses.
  return process.env[ORCAD_WSL_HOST_ENV] === '1'
    ? Promise.resolve(resolveCodexCommand())
    : resolveCodexCommandAsync({ skipWindowsAppExecutionAliases: true })
}

/** Same-turn status read for launch validation and synchronous status callers. */
export function readKnownCodexHookAnswer(
  codexPath: string = resolveCodexCommand()
): CodexHookAnswer | null {
  const fingerprint = fingerprintCodexSync(codexPath)
  if (fingerprint === null) {
    return codexNotFound(codexPath)
  }
  const command = getManagedCommand(getManagedScriptPath())
  const current = readCurrentAnswer(codexPath, command, fingerprint)
  if (current && current.kind !== 'pending') {
    return current
  }
  return (
    readMemoizedCodexHookAnswerSync(codexPath, command, fingerprint) ??
    (derivations.has(fingerprint) ? CODEX_ANSWER_AWAITED : current)
  )
}

/** Latest definitive in-memory answer for this process, ignoring stale disk-only memo entries. */
export async function readFreshCodexHookAnswerAsync(
  codexPath?: string
): Promise<CodexHookAnswer | null> {
  codexPath ??= await resolveCodexCommandForHookLookup()
  const command = getManagedCommand(getManagedScriptPath())
  const { fingerprint, latest, contended } = await resolveStableFingerprint(codexPath)
  if (contended) {
    return pickContendedCodexHookAnswer(latest, command, null, true)
  }
  if (fingerprint === null) {
    return null
  }
  const current = readCurrentAnswer(codexPath, command, fingerprint)
  return current && current.kind !== 'pending' ? current : null
}

/** Read status from memory or disk without spawning Codex. */
export async function readKnownCodexHookAnswerAsync(
  codexPath?: string
): Promise<CodexHookAnswer | null> {
  codexPath ??= await resolveCodexCommandForHookLookup()
  const command = getManagedCommand(getManagedScriptPath())
  const initial = await resolveStableFingerprint(codexPath)
  if (initial.contended) {
    return pickContendedCodexHookAnswer(initial.latest, command, CODEX_ANSWER_AWAITED)
  }
  const fingerprint = initial.fingerprint
  if (fingerprint === null) {
    return codexNotFound(codexPath)
  }
  const current = readCurrentAnswer(codexPath, command, fingerprint)
  if (current && current.kind !== 'pending') {
    return current
  }
  const knownBefore = getLatestCodexHookAnswerForPath(codexPath)
  const memoized = await readMemoizedCodexHookAnswer(codexPath, command, fingerprint)
  const knownAfter = getLatestCodexHookAnswerForPath(codexPath)
  const refreshedState =
    memoized !== null || knownAfter !== knownBefore
      ? await resolveStableFingerprint(codexPath)
      : { fingerprint, latest: knownAfter?.known, contended: false }
  if (refreshedState.contended) {
    return pickContendedCodexHookAnswer(refreshedState.latest, command, CODEX_ANSWER_AWAITED)
  }
  const refreshed = refreshedState.fingerprint
  if (refreshed === null) {
    return codexNotFound(codexPath)
  }
  // Read in-memory state after the final await so a newly remembered refusal beats stale memo hashes.
  const latest = readCurrentAnswer(codexPath, command, refreshed)
  if (refreshed !== fingerprint) {
    return latest ?? (derivations.has(refreshed) ? CODEX_ANSWER_AWAITED : null)
  }
  if (latest && latest.kind !== 'pending') {
    return latest
  }
  return memoized ?? (derivations.has(fingerprint) ? CODEX_ANSWER_AWAITED : latest)
}

/** Return null when the answer exceeds the launch wait budget; never blocks launch on advisory memo writes. */
export function resolveCodexHookAnswerForLaunch(waitMs: number): Promise<CodexHookAnswer | null> {
  return withTimeout<CodexHookAnswer | null>(
    resolveCodexHookAnswer(undefined, waitMs === 0, false),
    waitMs,
    null
  )
}

/** Include all remembered versions to recognize Orca's earlier approvals. */
export function readEveryKnownCodexHookHashes(): CodexHookHashes[] {
  return [...readAnsweredCodexHookHashes(), ...readEveryMemoizedCodexHookHashes()]
}

/** Off-main-thread read of all remembered versions' hashes for async opt-out and reconciliation. */
export async function readEveryKnownCodexHookHashesAsync(): Promise<CodexHookHashes[]> {
  return [...readAnsweredCodexHookHashes(), ...(await readEveryMemoizedCodexHookHashesAsync())]
}

/** Only the answers held in this process's memory. */
export function readAnsweredCodexHookHashes(): CodexHookHashes[] {
  return listAnsweredCodexHookHashes()
}

export const _internals = {
  resetForTesting(): void {
    clearCodexHookAnswerStore()
    derivations.clear()
    derivationAnswers.clear()
    appPathReady = null
  },
  async drainDerivationsForTesting(): Promise<void> {
    await Promise.allSettled(derivations.values())
  }
}
