import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { dedupeInFlightRun } from '../../../runtime/concurrency/in-flight-run-dedupe'
import {
  resolveCodexCommand,
  resolveCodexCommandAsync,
  resolveCodexCommandForSpawn
} from '../../../codex-cli/command'
import { getManagedScriptPath } from '../../hooks/definitions/codex-hook-definition'
import { buildCodexHookCommand as getManagedCommand } from '../../hooks/definitions/codex-hook-command-form'
import {
  deriveCodexHookHashes,
  probeCodexVersion,
  sweepStaleCodexScratchHomes,
  type CodexHookAnswer,
  type CodexHookHashes
} from './codex-hook-trust-derivation'
import {
  CODEX_DIGEST_PENDING,
  fingerprintCodex,
  fingerprintCodexSync
} from './codex-binary-fingerprint'
import {
  memoizeCodexHookAnswer,
  readEveryMemoizedCodexHookHashes,
  readEveryMemoizedCodexHookHashesAsync,
  readMemoizedCodexHookAnswer,
  readMemoizedCodexHookAnswerSync,
  readMemoizedVersionAnswer
} from './codex-hook-trust-memo'
import { normalizeRuntimePathForComparison as codexBinaryKey } from '../../../../shared/file-access/cross-platform-path'
import { errorMessage } from '../../../../shared/errors/error-message'

// Cold hash derivation must not delay launches beyond this bound.
export const CODEX_HOOK_LAUNCH_WAIT_MS = 3_000
// Retry boot-time failures without requiring an app restart.
const PENDING_RETRY_MS = 60_000

type KnownAnswer = {
  fingerprint: string
  command: string
  answer: CodexHookAnswer
  retryAt?: number
}

// Re-probe persisted binary versions once per process before trusting their answers.
const answers = new Map<string, KnownAnswer>()
const derivations = new Map<string, Promise<CodexHookAnswer>>()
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
  zeroWait = false
): Promise<CodexHookAnswer> {
  // A warm answer must still be able to beat the existing zero-wait timer.
  const warm = zeroWait ? fingerprintCodexSync(codexPath) : CODEX_DIGEST_PENDING
  const fingerprint = warm === CODEX_DIGEST_PENDING ? await fingerprintCodex(codexPath) : warm
  if (fingerprint === null) {
    // Do not cache absence: PATH hydration or an install may make the binary available.
    return codexNotFound(codexPath)
  }
  const known = answers.get(codexBinaryKey(codexPath))
  if (
    known?.fingerprint === fingerprint &&
    known.command === command &&
    (known.retryAt ?? Infinity) > Date.now()
  ) {
    return known.answer
  }
  if (!appPathReady) {
    const answer = zeroWait
      ? readMemoizedCodexHookAnswerSync(codexPath, command, fingerprint)
      : await readMemoizedCodexHookAnswer(codexPath, command, fingerprint)
    return answer ?? { kind: 'pending', failure: 'Orca has not asked Codex yet' }
  }
  return dedupeInFlightRun(derivations, fingerprint, () =>
    askCodexForHookHashes(codexPath, command, fingerprint)
  )
}

async function askCodexForHookHashes(
  codexPath: string,
  command: string,
  fingerprint: string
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
    answer = { kind: 'pending', failure: errorMessage(error) }
  }
  if (answer.kind === 'pending') {
    // Throttle repeated failures while allowing boot-time PATH issues to recover.
    return remember(codexPath, {
      fingerprint,
      command,
      answer,
      retryAt: Date.now() + PENDING_RETRY_MS
    })
  }
  memoizeCodexHookAnswer(codexPath, fingerprint, command, answer)
  return remember(codexPath, { fingerprint, command, answer })
}

function remember(codexPath: string, known: KnownAnswer): CodexHookAnswer {
  answers.set(codexBinaryKey(codexPath), known)
  return known.answer
}

/** The Codex on the same hydrated PATH that panes use; off the event loop on Windows. */
export async function resolveAppCodexPath(): Promise<string> {
  await appPathReady
  return resolveCodexCommandForSpawn()
}

/** Query the Codex on PATH only in app main; pass a path from resolveAppCodexPath to skip re-resolving it. */
export async function resolveCodexHookAnswer(
  codexPath?: string,
  zeroWait = false
): Promise<CodexHookAnswer> {
  // Resolve the same hydrated PATH that panes use.
  await appPathReady
  return lookupCodexHookAnswer(
    codexPath ?? (zeroWait ? resolveCodexCommand() : await resolveCodexCommandForHookLookup()),
    getManagedCommand(getManagedScriptPath()),
    zeroWait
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
  if (fingerprint === CODEX_DIGEST_PENDING) {
    return CODEX_ANSWER_AWAITED
  }
  const command = getManagedCommand(getManagedScriptPath())
  const current = readCurrentAnswer(codexPath, command, fingerprint)
  if (current?.kind === 'hashes') {
    return current
  }
  return (
    readMemoizedCodexHookAnswerSync(codexPath, command, fingerprint) ??
    (derivations.has(fingerprint) ? CODEX_ANSWER_AWAITED : current)
  )
}

/** Read status from memory or disk without spawning Codex. */
export async function readKnownCodexHookAnswerAsync(
  codexPath?: string
): Promise<CodexHookAnswer | null> {
  codexPath ??= await resolveCodexCommandForHookLookup()
  const fingerprint = await fingerprintCodex(codexPath)
  if (fingerprint === null) {
    return codexNotFound(codexPath)
  }
  const command = getManagedCommand(getManagedScriptPath())
  const current = readCurrentAnswer(codexPath, command, fingerprint)
  if (current?.kind === 'hashes') {
    return current
  }
  const memoized = await readMemoizedCodexHookAnswer(codexPath, command, fingerprint)
  // A newly completed derivation can supersede an already-opened memo snapshot.
  const latest = readCurrentAnswer(codexPath, command, fingerprint)
  return latest && latest !== current && latest.kind !== 'pending'
    ? latest
    : (memoized ?? (derivations.has(fingerprint) ? CODEX_ANSWER_AWAITED : latest))
}

function readCurrentAnswer(
  codexPath: string,
  command: string,
  fingerprint: string
): CodexHookAnswer | null {
  const known = answers.get(codexBinaryKey(codexPath))
  return known?.fingerprint === fingerprint && known.command === command ? known.answer : null
}

export const CODEX_ANSWER_AWAITED: CodexHookAnswer = {
  kind: 'pending',
  failure: 'waiting for Codex to answer'
}

function codexNotFound(codexPath: string): CodexHookAnswer {
  return {
    kind: 'pending',
    failure: `Orca could not find Codex at ${codexPath}`,
    codexMissing: true
  }
}

/** Return null when the answer exceeds the launch wait budget. */
export function resolveCodexHookAnswerForLaunch(waitMs: number): Promise<CodexHookAnswer | null> {
  return withTimeout<CodexHookAnswer | null>(
    resolveCodexHookAnswer(undefined, waitMs === 0),
    waitMs,
    null
  )
}

/** Include all remembered versions to recognize Orca's earlier approvals. */
export function readEveryKnownCodexHookHashes(): CodexHookHashes[] {
  return [...readAnsweredCodexHookHashes(), ...readEveryMemoizedCodexHookHashes()]
}

export async function readEveryKnownCodexHookHashesAsync(): Promise<CodexHookHashes[]> {
  const memoized = await readEveryMemoizedCodexHookHashesAsync()
  return [...readAnsweredCodexHookHashes(), ...memoized]
}

/** Only the answers held in this process's memory. */
export function readAnsweredCodexHookHashes(): CodexHookHashes[] {
  return [...answers.values()].flatMap(({ answer }) =>
    answer.kind === 'hashes' ? [answer.hashes] : []
  )
}

export const _internals = {
  resetForTesting(): void {
    answers.clear()
    derivations.clear()
    appPathReady = null
  }
}
