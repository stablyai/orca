// Bounded per-host file-proof and source-resolution cache for at-rest provider history catch-up.
// Stores only metadata (paths, stat proofs, verified boundaries, ENOENT cooldowns) — never payloads.

import { stat } from 'node:fs/promises'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isMissingTranscriptPathError } from '../../../ai-vault/discovery/session-path-absence'

export const AT_REST_HISTORY_SOURCE_CACHE_MAX_ENTRIES = 256
export const AT_REST_HISTORY_NEGATIVE_COOLDOWN_MS = 30_000

export type AtRestHistoryProofStatus = 'clean' | 'declined'

export type AtRestHistoryFileProof = {
  transcriptPath: string
  size: number
  mtimeMs: number
  ino: number
  stamp: string
}

export type AtRestHistorySourceIdentity = {
  sessionId: string
  runtime: string
  provider: string
  home: string
  head: string
  incarnation: string | number
  epoch: string
}

export type AtRestHistorySourceToken = {
  readonly sessionId: string
  readonly identityKey: string
  readonly isAlive: () => boolean
  readonly finish: () => void
}

type CachedEntry =
  | {
      kind: 'found'
      status: AtRestHistoryProofStatus
      identityKey: string
      proof: AtRestHistoryFileProof
      lastCleanProof?: AtRestHistoryFileProof
      boundary?: string
      offset?: number
    }
  | {
      kind: 'missing'
      identityKey: string
      negativeUntil: number
      lastCleanProof?: AtRestHistoryFileProof
    }

export type AtRestHistoryProbeResult =
  | { kind: 'unchanged'; status: AtRestHistoryProofStatus; proof: AtRestHistoryFileProof }
  | {
      kind: 'changed'
      proof: AtRestHistoryFileProof
      previousProof: AtRestHistoryFileProof
      previousCleanProof?: AtRestHistoryFileProof
    }
  | { kind: 'cooldown' }
  | { kind: 'miss'; previousCleanProof?: AtRestHistoryFileProof }
  | { kind: 'unavailable'; error: unknown }

export type AtRestHistoryStatResult =
  | { kind: 'found'; proof: AtRestHistoryFileProof }
  | { kind: 'missing' }
  | { kind: 'unavailable'; error: unknown }

export type AtRestHistoryResolveResult =
  | { kind: 'found'; transcriptPath: string }
  | { kind: 'missing' }
  | { kind: 'unavailable'; error?: unknown }

export type AtRestHistoryWriteInput = {
  proof: AtRestHistoryFileProof
  boundary?: string
  offset?: number
  signal?: AbortSignal
  assertCurrent?: () => void
}

export type AtRestHistorySourceCache = {
  begin: (sessionId: string, identityKey: string) => AtRestHistorySourceToken
  probe: (input: {
    sessionId: string
    identityKey: string
    boundary?: string
    signal?: AbortSignal
    assertCurrent?: () => void
  }) => Promise<AtRestHistoryProbeResult>
  statAdmittedFile: (
    transcriptPath: string,
    signal?: AbortSignal,
    assertCurrent?: () => void
  ) => Promise<AtRestHistoryStatResult>
  commitClean: (token: AtRestHistorySourceToken, input: AtRestHistoryWriteInput) => boolean
  recordDeclined: (token: AtRestHistorySourceToken, input: AtRestHistoryWriteInput) => boolean
  recordMissing: (
    token: AtRestHistorySourceToken,
    input?: { signal?: AbortSignal; assertCurrent?: () => void }
  ) => boolean
  forget: (sessionId: string) => void
  clear: () => void
  readonly size: number
}

export const buildAtRestHistoryIdentityKey = (id: AtRestHistorySourceIdentity): string =>
  JSON.stringify([
    id.sessionId,
    id.runtime,
    id.provider,
    id.home,
    id.head,
    String(id.incarnation),
    id.epoch
  ])

export const isAtRestHistoryProofEqual = (
  a: AtRestHistoryFileProof,
  b: AtRestHistoryFileProof
): boolean =>
  a.transcriptPath === b.transcriptPath &&
  a.mtimeMs === b.mtimeMs &&
  a.size === b.size &&
  a.ino === b.ino

/** Detects file truncation or inode replacement against a previously verified proof. */
export const isAtRestHistoryProofRegressed = (
  previous: AtRestHistoryFileProof,
  current: AtRestHistoryFileProof
): boolean =>
  current.size < previous.size ||
  (previous.ino !== 0 && current.ino !== 0 && current.ino !== previous.ino)

export function createAtRestHistorySourceCache(options?: {
  maxEntries?: number
  negativeCooldownMs?: number
  now?: () => number
}): AtRestHistorySourceCache {
  const maxEntries = options?.maxEntries ?? AT_REST_HISTORY_SOURCE_CACHE_MAX_ENTRIES
  const negativeCooldownMs = options?.negativeCooldownMs ?? AT_REST_HISTORY_NEGATIVE_COOLDOWN_MS
  const now = options?.now ?? (() => Date.now())
  const entries = new BoundedMap<string, CachedEntry>({ maxEntries })
  const activeTokens = new Map<string, Set<{ alive: boolean }>>()

  const canWrite = (
    token: AtRestHistorySourceToken,
    signal?: AbortSignal,
    assertCurrent?: () => void
  ) => {
    if (!token.isAlive() || signal?.aborted) {
      return false
    }
    try {
      assertCurrent?.()
      return true
    } catch {
      return false
    }
  }

  const preservedCleanProof = (
    token: AtRestHistorySourceToken
  ): AtRestHistoryFileProof | undefined => {
    const existing = entries.peek(token.sessionId)
    return existing?.identityKey === token.identityKey ? existing.lastCleanProof : undefined
  }

  const recordFound = (
    status: AtRestHistoryProofStatus,
    token: AtRestHistorySourceToken,
    { proof, boundary, offset, signal, assertCurrent }: AtRestHistoryWriteInput
  ) =>
    canWrite(token, signal, assertCurrent) &&
    entries.set(token.sessionId, {
      kind: 'found',
      status,
      identityKey: token.identityKey,
      proof,
      lastCleanProof: status === 'clean' ? proof : preservedCleanProof(token),
      boundary,
      offset
    })

  const statAdmittedFile: AtRestHistorySourceCache['statAdmittedFile'] = async (
    transcriptPath,
    signal,
    assertCurrent
  ) => {
    signal?.throwIfAborted()
    assertCurrent?.()
    let info
    try {
      const pending = stat(transcriptPath)
      info = signal ? await waitForPromiseWithSignal(pending, signal) : await pending
    } catch (error) {
      signal?.throwIfAborted()
      return isMissingTranscriptPathError(error)
        ? { kind: 'missing' }
        : { kind: 'unavailable', error }
    }
    signal?.throwIfAborted()
    assertCurrent?.()
    if (!info.isFile()) {
      return { kind: 'unavailable', error: new Error('transcript-not-regular-file') }
    }
    const ino = Number.isFinite(info.ino) ? info.ino : 0
    return {
      kind: 'found',
      proof: {
        transcriptPath,
        size: info.size,
        mtimeMs: info.mtimeMs,
        ino,
        stamp: `${info.mtimeMs}:${info.size}`
      }
    }
  }

  return {
    begin(sessionId, identityKey) {
      const state = { alive: true }
      let bucket = activeTokens.get(sessionId)
      if (!bucket) {
        activeTokens.set(sessionId, (bucket = new Set()))
      }
      bucket.add(state)
      let finished = false
      return {
        sessionId,
        identityKey,
        isAlive: () => state.alive,
        finish: () => {
          if (finished) {
            return
          }
          finished = true
          state.alive = false
          const current = activeTokens.get(sessionId)
          current?.delete(state)
          if (current && current.size === 0) {
            activeTokens.delete(sessionId)
          }
        }
      }
    },

    async probe({ sessionId, identityKey, boundary, signal, assertCurrent }) {
      signal?.throwIfAborted()
      assertCurrent?.()
      const cached = entries.get(sessionId)
      if (!cached || cached.identityKey !== identityKey) {
        return { kind: 'miss' }
      }
      if (cached.kind === 'missing') {
        return now() < cached.negativeUntil
          ? { kind: 'cooldown' }
          : { kind: 'miss', previousCleanProof: cached.lastCleanProof }
      }
      const checked = await statAdmittedFile(cached.proof.transcriptPath, signal, assertCurrent)
      if (checked.kind === 'missing') {
        return { kind: 'miss', previousCleanProof: cached.lastCleanProof }
      }
      if (checked.kind === 'unavailable') {
        return checked
      }
      if (
        isAtRestHistoryProofEqual(cached.proof, checked.proof) &&
        (boundary === undefined || cached.boundary === boundary)
      ) {
        return { kind: 'unchanged', status: cached.status, proof: cached.proof }
      }
      return {
        kind: 'changed',
        proof: checked.proof,
        previousProof: cached.proof,
        previousCleanProof: cached.lastCleanProof
      }
    },

    statAdmittedFile,
    commitClean: (token, input) => recordFound('clean', token, input),
    recordDeclined: (token, input) => recordFound('declined', token, input),

    recordMissing(token, input) {
      if (!canWrite(token, input?.signal, input?.assertCurrent)) {
        return false
      }
      return entries.set(token.sessionId, {
        kind: 'missing',
        identityKey: token.identityKey,
        negativeUntil: now() + negativeCooldownMs,
        lastCleanProof: preservedCleanProof(token)
      })
    },

    forget(sessionId) {
      entries.delete(sessionId)
      const tokens = activeTokens.get(sessionId)
      if (tokens) {
        for (const state of tokens) {
          state.alive = false
        }
        activeTokens.delete(sessionId)
      }
    },

    clear() {
      entries.clear()
      for (const tokens of activeTokens.values()) {
        for (const state of tokens) {
          state.alive = false
        }
      }
      activeTokens.clear()
    },

    get size() {
      return entries.size
    }
  }
}
