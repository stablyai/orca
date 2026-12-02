import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { dedupeInFlightRun } from '../../../runtime/concurrency/in-flight-run-dedupe'
import { resolveCodexCommandForSpawn } from '../../../codex-cli/command'
import { runCodexHookFileTaskOffMain } from '../project-trust/codex-project-trust-worker-client'
import { getManagedScriptPath } from '../../hooks/definitions/codex-hook-definition'
import { buildCodexHookCommand as getManagedCommand } from '../../hooks/definitions/codex-hook-command-form'
import {
  deriveCodexHookHashes,
  fingerprintCodex,
  probeCodexVersion,
  sweepStaleCodexScratchHomes,
  type CodexHookAnswer,
  type CodexHookHashes
} from './codex-hook-trust-derivation'
import {
  readEveryMemoizedCodexHookHashesAsync,
  readMemoizedCodexHookAnswer,
  readMemoizedVersionAnswer
} from './codex-hook-trust-memo'
import { normalizeRuntimePathForComparison as codexBinaryKey } from '../../../../shared/file-access/cross-platform-path'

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
let appPathSettled = false

/** App main only; pathReady must settle without rejecting. */
export function startCodexHookHashLookup(
  pathReady: Promise<unknown>,
  maintenanceReady: Promise<unknown> = pathReady
): void {
  appPathReady = pathReady
  appPathSettled = false
  void pathReady.then(() => {
    if (appPathReady === pathReady) {
      appPathSettled = true
    }
  })
  void maintenanceReady.then(() => sweepStaleCodexScratchHomes())
}

/** Reuse known answers or query Codex in app main, deduplicated per binary. */
export async function lookupCodexHookAnswer(
  codexPath: string,
  command: string
): Promise<CodexHookAnswer> {
  const fingerprint = await fingerprintCodex(codexPath)
  return lookupFingerprintedCodex(codexPath, command, fingerprint)
}

function readCurrentAnswer(
  codexPath: string,
  command: string,
  fingerprint: string
): KnownAnswer | null {
  const known = answers.get(codexBinaryKey(codexPath))
  return known?.fingerprint === fingerprint && known.command === command ? known : null
}

async function lookupFingerprintedCodex(
  codexPath: string,
  command: string,
  fingerprint: string | null
): Promise<CodexHookAnswer> {
  if (fingerprint === null) {
    // Do not cache absence: PATH hydration or an install may make the binary available.
    return codexNotFound(codexPath)
  }
  const known = readCurrentAnswer(codexPath, command, fingerprint)
  if (known && (known.retryAt ?? Infinity) > Date.now()) {
    return known.answer
  }
  if (!appPathReady) {
    return (
      (await readMemoizedCodexHookAnswer(codexPath, command, fingerprint)) ?? {
        kind: 'pending',
        failure: 'Orca has not asked Codex yet'
      }
    )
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
    answer = { kind: 'pending', failure: error instanceof Error ? error.message : String(error) }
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
  remember(codexPath, { fingerprint, command, answer })
  void runCodexHookFileTaskOffMain({
    kind: 'memoize',
    codexPath,
    fingerprint,
    command,
    answer
  }).catch((error: unknown) => {
    console.warn('[codex-hook-trust] could not record Codex hook hashes:', error)
  })
  return answer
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
export async function resolveCodexHookAnswer(codexPath?: string): Promise<CodexHookAnswer> {
  // Resolve the same hydrated PATH that panes use.
  await appPathReady
  return lookupCodexHookAnswer(
    codexPath ?? (await resolveCodexCommandForSpawn()),
    getManagedCommand(getManagedScriptPath())
  )
}

/** Read status from memory or disk without spawning Codex. */
export async function readKnownCodexHookAnswer(
  codexPath?: string
): Promise<CodexHookAnswer | null> {
  codexPath ??= await resolveCodexCommandForSpawn()
  const fingerprint = await fingerprintCodex(codexPath)
  if (fingerprint === null) {
    return codexNotFound(codexPath)
  }
  const command = getManagedCommand(getManagedScriptPath())
  const current = readCurrentAnswer(codexPath, command, fingerprint)?.answer ?? null
  if (current?.kind === 'hashes') {
    return current
  }
  return (
    (await readMemoizedCodexHookAnswer(codexPath, command, fingerprint)) ??
    (derivations.has(fingerprint) ? CODEX_ANSWER_AWAITED : current)
  )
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
export async function resolveCodexHookAnswerForLaunch(
  waitMs: number
): Promise<CodexHookAnswer | null> {
  if (waitMs > 0) {
    return withTimeout<CodexHookAnswer | null>(resolveCodexHookAnswer(), waitMs, null)
  }
  if (appPathReady && !appPathSettled) {
    // A terminal opening before PATH hydration cannot use a provisional binary.
    void resolveCodexHookAnswer().catch(() => {})
    return null
  }
  // A plain terminal can use a verified hot answer without waiting for a Codex probe.
  try {
    const codexPath = await resolveAppCodexPath()
    const fingerprint = await fingerprintCodex(codexPath)
    const command = getManagedCommand(getManagedScriptPath())
    if (fingerprint === null || !appPathReady) {
      return await lookupFingerprintedCodex(codexPath, command, fingerprint)
    }
    const known = readCurrentAnswer(codexPath, command, fingerprint)
    if (known && (known.retryAt ?? Infinity) > Date.now()) {
      return known.answer
    }
    void lookupFingerprintedCodex(codexPath, command, fingerprint).catch(() => {})
    return null
  } catch {
    return null
  }
}

/** Include all remembered versions to recognize Orca's earlier approvals. */
export async function readEveryKnownCodexHookHashes(): Promise<CodexHookHashes[]> {
  return [...readRememberedCodexHookHashes(), ...(await readEveryMemoizedCodexHookHashesAsync())]
}

export function readRememberedCodexHookHashes(): CodexHookHashes[] {
  return [...answers.values()].flatMap(({ answer }) =>
    answer.kind === 'hashes' ? [answer.hashes] : []
  )
}

export const _internals = {
  resetForTesting(): void {
    answers.clear()
    derivations.clear()
    appPathReady = null
    appPathSettled = false
  }
}
