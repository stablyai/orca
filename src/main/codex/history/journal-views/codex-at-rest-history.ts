// Reconciles an idle Codex structured chat journal with completed external terminal turns on disk
// without spawning codex app-server, using the shared bounded file-proof cache.

import { join } from 'node:path'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import * as handles from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { pendingAgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { isNativeLocalLocation as supportsCodexStructuredLocation } from '../../../../shared/execution-host/execution-host'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import * as catchUp from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { StructuredAgentSessionGoneRun } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import * as source from '../../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { admitTranscriptPath } from '../../../native-chat/transcript-discovery/transcript-path-admission'
import { selectCodexHistoryTurn } from '../../structured/threads/codex-structured-thread-history-pages'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  rolloutTwinPath
} from '../rollouts/codex-rollout-compressed-twin'
import { findCodexStoreRollout } from '../rollouts/codex-store-rollout'
import { createCodexHistoryImportPlan } from './codex-history-import-plan'
import { readCodexHistoryJournalView } from './codex-history-journal-view'
import * as rolloutRead from './codex-at-rest-history-read'

export const CODEX_AT_REST_TIMEOUT_MS = 10_000
export const CODEX_AT_REST_MAX_BYTES = 8 * 1024 * 1024
export const CODEX_AT_REST_MAX_RECORDS = 2_000
const OVER_CAPS = new Set(['history-workspace-too-large', 'too-large'])

export type CodexAtRestHistoryReconciler = {
  reconcile: (input: StructuredAgentSessionGoneRun) => Promise<void>
  forget: (sessionId: string) => void
  clear: () => void
  readonly cacheSize: number
}

const isSafeId = (id: string) => id.length > 0 && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)
const boundaryOf = (c: { epoch: string; sequence: number }) => `${c.epoch}:${c.sequence}`

export function createCodexAtRestHistoryReconciler(options?: {
  cache?: source.AtRestHistorySourceCache
  now?: () => number
  timeoutMs?: number
  maxBytes?: number
  maxRecords?: number
}): CodexAtRestHistoryReconciler {
  const {
    cache = source.createAtRestHistorySourceCache({ now: options?.now }),
    timeoutMs = CODEX_AT_REST_TIMEOUT_MS,
    maxBytes = CODEX_AT_REST_MAX_BYTES,
    maxRecords = CODEX_AT_REST_MAX_RECORDS
  } = options ?? {}

  const resolveProof = async (
    sessionsDir: string,
    threadId: string,
    token: source.AtRestHistorySourceToken,
    ctx: { signal: AbortSignal; assertCurrent?: () => void }
  ): Promise<source.AtRestHistoryFileProof | null> => {
    const found = await findCodexStoreRollout(sessionsDir, threadId, {
      strictErrors: true,
      singleHome: true,
      ...ctx
    }).catch((err: unknown) => {
      ctx.signal.throwIfAborted()
      ctx.assertCurrent?.()
      if (err instanceof Error && err.message.startsWith('session-')) {
        throw err
      }
      return undefined
    })
    if (!found) {
      if (found === null) {
        cache.recordMissing(token, ctx)
      }
      return null
    }
    const admitted = await admitTranscriptPath(sessionsDir, found)
    ctx.signal.throwIfAborted()
    ctx.assertCurrent?.()
    const statted =
      admitted && (await cache.statAdmittedFile(admitted.path, ctx.signal, ctx.assertCurrent))
    if (statted?.kind === 'missing') {
      cache.recordMissing(token, ctx)
    }
    return statted?.kind === 'found' ? statted.proof : null
  }

  const promoteTwin = async (
    sessionsDir: string,
    cached: source.AtRestHistoryFileProof,
    ctx: { signal: AbortSignal; assertCurrent?: () => void }
  ): Promise<source.AtRestHistoryFileProof | null> => {
    if (!cached.transcriptPath.toLowerCase().endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
      return null
    }
    const twinPath = rolloutTwinPath(cached.transcriptPath)
    const twin = await cache.statAdmittedFile(twinPath, ctx.signal, ctx.assertCurrent)
    if (twin.kind !== 'found' || (cached.size > 0 && twin.proof.mtimeMs < cached.mtimeMs)) {
      return null
    }
    const admitted = await admitTranscriptPath(sessionsDir, twinPath)
    ctx.signal.throwIfAborted()
    ctx.assertCurrent?.()
    if (!admitted) {
      return null
    }
    const re =
      admitted.path === twinPath
        ? twin
        : await cache.statAdmittedFile(admitted.path, ctx.signal, ctx.assertCurrent)
    return re.kind === 'found' ? re.proof : null
  }

  return {
    async reconcile(input) {
      const { record, journal, logger, assertCurrent } = input
      const head = activeProviderContext(record).head?.handle
      const acct = record.launchedAccount?.accountHome
      const home =
        acct && isLegacyAgentSessionAccountHome(acct)
          ? acct.path
          : isLegacyAgentSessionAccountHome(record.accountHome)
            ? record.accountHome.path
            : ''
      const rw = record.rewind
      if (
        record.provider !== 'codex' ||
        !supportsCodexStructuredLocation(record.location) ||
        !isLegacyAgentSessionAccountHome(record.accountHome) ||
        !home.trim() ||
        !head ||
        !handles.isAgentSessionProviderHandleInNamespace(
          head,
          handles.CODEX_STRUCTURED_HANDLE_NAMESPACE
        ) ||
        !isSafeId(head.nativeId) ||
        rw?.phase === 'prepared' ||
        rw?.phase === 'provider-succeeded' ||
        pendingAgentSessionRewindFork(rw, head.nativeId)?.replacesSessionId === head.nativeId
      ) {
        return
      }
      const threadId = head.nativeId
      const sessionsDir = join(home, 'sessions')
      const cursor = journal.cursor()
      const identityKey = source.buildAtRestHistoryIdentityKey({
        sessionId: record.sessionId,
        runtime: `${record.location.executionHostId}:${record.location.wslDistro ?? ''}`,
        provider: record.provider,
        home,
        head: threadId,
        incarnation: record.currentFence,
        epoch: cursor.epoch
      })
      const deadline = Date.now() + timeoutMs
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('at-rest-deadline')), timeoutMs)
      timer.unref?.()
      const onAbort = () => controller.abort(input.signal?.reason)
      input.signal?.addEventListener('abort', onAbort, { once: true })
      if (input.signal?.aborted) {
        onAbort()
      }
      const ctx = { signal: controller.signal, assertCurrent }
      const token = cache.begin(record.sessionId, identityKey)
      try {
        controller.signal.throwIfAborted()
        assertCurrent?.()
        const probed = await cache.probe({
          sessionId: record.sessionId,
          identityKey,
          boundary: boundaryOf(cursor),
          ...ctx
        })
        const promoted =
          probed.kind === 'unchanged' ? await promoteTwin(sessionsDir, probed.proof, ctx) : null
        if (
          (probed.kind === 'unchanged' && !promoted) ||
          probed.kind === 'cooldown' ||
          probed.kind === 'unavailable'
        ) {
          return
        }
        const proof =
          promoted ??
          (probed.kind === 'changed'
            ? probed.proof
            : await resolveProof(sessionsDir, threadId, token, ctx))
        if (!proof) {
          return
        }
        const prevClean = probed.kind === 'unchanged' ? undefined : probed.previousCleanProof
        const isTwinSwitch =
          prevClean !== undefined &&
          rolloutTwinPath(prevClean.transcriptPath) === proof.transcriptPath
        if (prevClean && !isTwinSwitch && source.isAtRestHistoryProofRegressed(prevClean, proof)) {
          cache.recordDeclined(token, { proof, boundary: boundaryOf(cursor), ...ctx })
          return
        }
        let sourceChanged = false,
          declined = false
        const outcome = await catchUp.runHistoryCatchUp({
          agentName: 'Codex',
          scope: 'codex-at-rest-history',
          sessionId: record.sessionId,
          sink: createAtRestHistorySink(journal, record.currentFence, async () => {
            const re = await cache.statAdmittedFile(proof.transcriptPath, ctx.signal, assertCurrent)
            const ok = re.kind === 'found' && source.isAtRestHistoryProofEqual(re.proof, proof)
            sourceChanged ||= !ok
            return ok
          }),
          signal: controller.signal,
          assertCurrent,
          timeoutMs: Math.max(1, deadline - Date.now()),
          logger,
          readView: (history, signal) => readCodexHistoryJournalView(history, threadId, signal),
          prepare: async ({ view: readView, history, signal, check, yieldTurn }) => {
            const view = await readView()
            check()
            if (
              (await history.reads.runningTurn({ signal })) !== null ||
              view.unresolvedOrigin ||
              (view.unresolvedIds?.size ?? 0) > 0 ||
              (view.openTools?.size ?? 0) > 0
            ) {
              declined = true
              return null
            }
            const turns = await rolloutRead.readCodexAtRestRolloutTurns({
              filePath: proof.transcriptPath,
              sessionsDir,
              threadId,
              signal,
              assertCurrent,
              maxBytes,
              maxRecords,
              onDecline: () => (declined = true)
            })
            check()
            const suffix = turns ? rolloutRead.selectCodexAtRestSuffixTurns(turns, view) : null
            if (!turns || !suffix) {
              declined ||= turns !== null
              return null
            }
            if (!suffix.length) {
              return []
            }
            const staging = createCodexHistoryImportPlan({
              sessionId: record.sessionId,
              threadId,
              epoch: history.cursor().epoch,
              reads: history.reads,
              nativePromptKeys: view.nativePromptKeys,
              outsideNotice:
                view.hasRows && !view.endedOutside
                  ? catchUp.continuedOutsideNotice(false)
                  : undefined,
              check
            })
            try {
              let groupId: unknown
              for (const turn of suffix.map((item) =>
                rolloutRead.toCodexAtRestTurnRecord(threadId, item)
              )) {
                check()
                if (!selectCodexHistoryTurn(turn, view)) {
                  continue
                }
                if (groupId !== turn.id) {
                  staging.completeTurn()
                }
                groupId = turn.id
                await staging.restore(turn)
                await yieldTurn()
              }
              const plan = staging.finish()
              return plan ? { ...plan, expectedCursor: view.physicalCursor } : []
            } catch (error) {
              declined ||= error instanceof Error && OVER_CAPS.has(error.message)
              throw error
            } finally {
              staging.dispose()
            }
          }
        })
        if (outcome === 'committed' || outcome === 'checked') {
          cache.commitClean(token, {
            proof,
            boundary: boundaryOf(journal.cursor()),
            offset: proof.size,
            ...ctx
          })
        } else if (declined && !sourceChanged && !controller.signal.aborted) {
          cache.recordDeclined(token, { proof, boundary: boundaryOf(cursor), ...ctx })
        }
      } finally {
        token.finish()
        clearTimeout(timer)
        input.signal?.removeEventListener('abort', onAbort)
      }
    },
    forget: (sessionId) => cache.forget(sessionId),
    clear: () => cache.clear(),
    get cacheSize() {
      return cache.size
    }
  }
}
