import { dirname } from 'node:path'
import { isLegacySharedCodexHome } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import * as source from '../../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import * as twin from '../rollouts/codex-rollout-compressed-twin'
import { findSingleHomeRollout } from '../rollouts/codex-store-rollout'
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
    ctx: RunCtx
  ) => {
    const lookup = findSingleHomeRollout(sessionsDir, threadId, { strictErrors: true, ...ctx })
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

  const promoteTwin = async (dir: string, cached: source.AtRestHistoryFileProof, ctx: RunCtx) => {
    const compressed = cached.transcriptPath.endsWith(twin.COMPRESSED_ROLLOUT_SUFFIX)
    if (
      !compressed &&
      (now() < (nextTwinCheck.get(cached) ?? 0) || isLegacySharedCodexHome(dirname(dir)))
    ) {
      return null
    }
    const twinPath = twin.rolloutTwinPath(cached.transcriptPath)
    const st = await cache.statAdmittedFile(twinPath, ctx.signal, ctx.assertCurrent)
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
      return null
    }
    const re =
      admitted.path === twinPath
        ? st
        : await cache.statAdmittedFile(admitted.path, ctx.signal, ctx.assertCurrent)
    return re.kind === 'found' ? re.proof : null
  }

  return { resolveProof, promoteTwin, nextTwinCheck }
}
