import { dirname } from 'node:path'
import { isLegacySharedCodexHome } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import * as source from '../../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import * as twin from '../rollouts/codex-rollout-compressed-twin'
import { findSingleHomeRollout } from '../rollouts/codex-store-rollout'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import * as rolloutRead from './codex-at-rest-history-read'

type RunCtx = { signal: AbortSignal; assertCurrent?: () => void }

export function createCodexRolloutProofLookup(
  cache: source.AtRestHistorySourceCache,
  now: () => number
) {
  const nextTwinCheck = new WeakMap<source.AtRestHistoryFileProof, number>()

  const resolveProof = async (
    sessionsDir: string,
    threadId: string,
    token: source.AtRestHistorySourceToken,
    ctx: RunCtx,
    warm: boolean,
    hint?: string
  ) => {
    const legacy = isLegacySharedCodexHome(dirname(sessionsDir))
    if (hint && parseCodexRolloutThreadId(hint)?.threadId === threadId.toLowerCase()) {
      const plain = hint.endsWith(twin.COMPRESSED_ROLLOUT_SUFFIX)
        ? twin.rolloutTwinPath(hint)
        : hint
      for (const candidate of legacy ? [plain] : [plain, twin.rolloutTwinPath(plain)]) {
        const admitted = await rolloutRead.admitCodexRolloutPath(sessionsDir, candidate, ctx)
        if (admitted.kind === 'rejected') {
          return null
        }
        if (admitted.kind !== 'found') {
          continue
        }
        const st = await cache.statAdmittedFile(admitted.path, ctx.signal, ctx.assertCurrent)
        if (st.kind !== 'found') {
          return null
        }
        return (await promoteTwin(sessionsDir, st.proof, ctx, true)) ?? st.proof
      }
      cache.recordMissing(token, ctx)
      return null
    }
    const lookup = findSingleHomeRollout(sessionsDir, threadId, {
      strictErrors: true,
      ...ctx,
      streamDirectory: warm
    })
    const found = await waitForPromiseWithSignal(lookup, ctx.signal).catch((err: unknown) => {
      ctx.signal.throwIfAborted()
      ctx.assertCurrent?.()
      if (err instanceof Error && err.message.startsWith('session-')) {
        throw err
      }
      return undefined
    })
    const admitted = found ? await rolloutRead.admitCodexRolloutPath(sessionsDir, found, ctx) : null
    const statted =
      admitted?.kind === 'found'
        ? await cache.statAdmittedFile(admitted.path, ctx.signal, ctx.assertCurrent)
        : null
    if (found === null || admitted?.kind === 'missing' || statted?.kind === 'missing') {
      cache.recordMissing(token, ctx)
    }
    return statted?.kind === 'found' ? statted.proof : null
  }

  const promoteTwin = async (
    dir: string,
    cached: source.AtRestHistoryFileProof,
    ctx: RunCtx,
    force = false
  ) => {
    const compressed = cached.transcriptPath.endsWith(twin.COMPRESSED_ROLLOUT_SUFFIX)
    if (
      !compressed &&
      ((!force && now() < (nextTwinCheck.get(cached) ?? 0)) ||
        isLegacySharedCodexHome(dirname(dir)))
    ) {
      return null
    }
    const twinPath = twin.rolloutTwinPath(cached.transcriptPath)
    const st = await cache.statAdmittedFile(twinPath, ctx.signal, ctx.assertCurrent)
    if (st.kind === 'unavailable') {
      throw st.error
    }
    nextTwinCheck.set(cached, now() + source.AT_REST_HISTORY_NEGATIVE_COOLDOWN_MS)
    if (
      st.kind !== 'found' ||
      (compressed
        ? cached.size > 0 && st.proof.mtimeMs < cached.mtimeMs
        : !st.proof.size || st.proof.mtimeMs <= cached.mtimeMs)
    ) {
      return null
    }
    const admitted = await rolloutRead.admitCodexRolloutPath(dir, twinPath, ctx)
    if (admitted.kind !== 'found') {
      throw new Error('session-rollout-twin-changed')
    }
    const re =
      admitted.path === twinPath
        ? st
        : await cache.statAdmittedFile(admitted.path, ctx.signal, ctx.assertCurrent)
    if (re.kind !== 'found') {
      throw new Error('session-rollout-twin-changed')
    }
    return re.proof
  }

  async function probe(input: {
    sessionsDir: string
    threadId: string
    token: source.AtRestHistorySourceToken
    ctx: RunCtx
    boundary: string
    committedAt?: number
    maxBytes: number
    hint?: string
  }) {
    const { sessionsDir, threadId, token, ctx, boundary, committedAt, maxBytes, hint } = input
    const probed = await cache.probe({
      sessionId: token.sessionId,
      identityKey: token.identityKey,
      boundary,
      ...ctx
    })
    let proof: source.AtRestHistoryFileProof | null
    switch (probed.kind) {
      case 'cooldown':
      case 'unavailable':
        return null
      case 'unchanged':
        proof = await promoteTwin(sessionsDir, probed.proof, ctx)
        break
      case 'changed': {
        proof = probed.proof
        const due = nextTwinCheck.get(probed.previousProof) ?? 0
        const force =
          committedAt !== undefined &&
          proof.mtimeMs > committedAt &&
          (proof.size !== probed.previousProof.size ||
            !probed.previousCleanProof ||
            proof.size > probed.previousCleanProof.size)
        if (committedAt !== undefined && (force || now() >= due)) {
          proof = (await promoteTwin(sessionsDir, proof, ctx, true)) ?? proof
        } else {
          nextTwinCheck.set(proof, due)
        }
        break
      }
      case 'miss':
        proof = await resolveProof(
          sessionsDir,
          threadId,
          token,
          ctx,
          committedAt !== undefined,
          hint
        )
        break
    }
    if (!proof) {
      return null
    }
    if (!nextTwinCheck.has(proof)) {
      nextTwinCheck.set(proof, now() + source.AT_REST_HISTORY_NEGATIVE_COOLDOWN_MS)
    }
    const prevClean = probed.kind === 'unchanged' ? undefined : probed.previousCleanProof
    const isTwinSwitch =
      prevClean !== undefined &&
      twin.rolloutTwinPath(prevClean.transcriptPath) === proof.transcriptPath
    if (prevClean && !isTwinSwitch && source.isAtRestHistoryProofRegressed(prevClean, proof)) {
      cache.recordDeclined(token, { proof, boundary, ...ctx })
      return null
    }
    if (committedAt !== undefined) {
      const stamp = { proof, boundary, ...ctx }
      if (proof.mtimeMs <= committedAt) {
        cache.commitClean(token, stamp)
        return null
      }
      if (
        (!proof.transcriptPath.endsWith(twin.COMPRESSED_ROLLOUT_SUFFIX) && proof.size > maxBytes) ||
        (prevClean && !isTwinSwitch && proof.size <= prevClean.size)
      ) {
        cache.recordDeclined(token, stamp)
        return null
      }
    }

    return proof
  }

  return { probe, promoteTwin }
}
