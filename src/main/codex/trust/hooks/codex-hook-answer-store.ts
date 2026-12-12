import { normalizeRuntimePathForComparison as codexBinaryKey } from '../../../../shared/file-access/cross-platform-path'
import {
  fingerprintCodex,
  type CodexHookAnswer,
  type CodexHookHashes
} from './codex-hook-trust-derivation'

export const CODEX_ANSWER_AWAITED: CodexHookAnswer = {
  kind: 'pending',
  failure: 'waiting for Codex to answer'
}

export function codexNotFoundAnswer(codexPath: string): CodexHookAnswer {
  return {
    kind: 'pending',
    failure: `Orca could not find Codex at ${codexPath}`,
    codexMissing: true
  }
}

export type KnownCodexHookAnswer = {
  fingerprint: string
  command: string
  answer: CodexHookAnswer
  retryAt?: number
}

type LatestPathAnswer = { known: KnownCodexHookAnswer }

// Re-probe persisted binary versions once per process before trusting their answers.
const answers = new Map<string, KnownCodexHookAnswer>()
const latestAnswerByPath = new Map<string, LatestPathAnswer>()

function answerKey(codexPath: string, fingerprint: string): string {
  return `${codexBinaryKey(codexPath)}\0${fingerprint}`
}

export function getStoredCodexHookAnswer(
  codexPath: string,
  fingerprint: string
): KnownCodexHookAnswer | undefined {
  return answers.get(answerKey(codexPath, fingerprint))
}

export function getLatestCodexHookAnswerForPath(codexPath: string): LatestPathAnswer | undefined {
  return latestAnswerByPath.get(codexBinaryKey(codexPath))
}

export function markLatestCodexHookAnswerForPath(
  codexPath: string,
  known: KnownCodexHookAnswer
): void {
  latestAnswerByPath.set(codexBinaryKey(codexPath), { known })
}

export function storeCodexHookAnswer(
  codexPath: string,
  known: KnownCodexHookAnswer,
  markLatest: boolean
): void {
  answers.set(answerKey(codexPath, known.fingerprint), known)
  if (answers.size > 64) {
    answers.delete(answers.keys().next().value!)
  }
  if (markLatest) {
    latestAnswerByPath.set(codexBinaryKey(codexPath), { known })
  }
}

export function readCurrentCodexHookAnswer(
  codexPath: string,
  command: string,
  fingerprint: string
): CodexHookAnswer | null {
  const known = answers.get(answerKey(codexPath, fingerprint))
  return known?.fingerprint === fingerprint && known.command === command ? known.answer : null
}

/** Re-fingerprint once if a different binary published for the same path mid-stat. */
export async function resolveStableCodexFingerprint(codexPath: string): Promise<{
  fingerprint: string | null
  latest: KnownCodexHookAnswer | undefined
  contended: boolean
}> {
  const key = codexBinaryKey(codexPath)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const seen = latestAnswerByPath.get(key)
    const fingerprint = await fingerprintCodex(codexPath)
    const latest = latestAnswerByPath.get(key)
    if (latest === seen || !latest || latest.known.fingerprint === fingerprint) {
      return { fingerprint, latest: latest?.known, contended: false }
    }
  }
  return { fingerprint: null, latest: latestAnswerByPath.get(key)?.known, contended: true }
}

export function pickContendedCodexHookAnswer<T>(
  latest: KnownCodexHookAnswer | undefined,
  command: string,
  fallback: T,
  refusedOnly = false
): CodexHookAnswer | T {
  if (!latest || latest.command !== command) {
    return fallback
  }
  return !refusedOnly || latest.answer.kind === 'refused' ? latest.answer : fallback
}

export function listAnsweredCodexHookHashes(): CodexHookHashes[] {
  return [...answers.values()].flatMap(({ answer }) =>
    answer.kind === 'hashes' ? [answer.hashes] : []
  )
}

export function clearCodexHookAnswerStore(): void {
  answers.clear()
  latestAnswerByPath.clear()
}
