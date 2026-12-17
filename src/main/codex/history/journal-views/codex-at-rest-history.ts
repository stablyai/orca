import { join } from 'node:path'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import * as handles from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { pendingAgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { isNativeLocalLocation as supportsCodexStructuredLocation } from '../../../../shared/execution-host/execution-host'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import * as catchUp from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type {
  StructuredAgentSessionGoneRun,
  StructuredAgentSessionExternalHistoryAdvanceInput as Advance
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import * as source from '../../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { selectCodexHistoryTurn } from '../../structured/threads/codex-structured-thread-history-pages'
import { createCodexHistoryImportPlan } from './codex-history-import-plan'
import { readCodexHistoryJournalView } from './codex-history-journal-view'
import { createCodexRolloutProofLookup } from './codex-at-rest-history-source'
import * as rolloutRead from './codex-at-rest-history-read'

const OVER_CAPS = new Set(['history-workspace-too-large', 'too-large'])

type Options = {
  livePath?: (id: string) => string | undefined
  now?: () => number
  maxBytes?: number
  maxRecords?: number
}
const isSafeId = (id: string) => id.length > 0 && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)
const boundaryOf = (c: { epoch: string; sequence: number }) => `${c.epoch}:${c.sequence}`

export function createCodexAtRestHistoryReconciler(options: Options = {}) {
  const { now = Date.now, maxBytes = 8 * 1024 * 1024, maxRecords = 2000 } = options
  const timeoutMs = 10_000
  const cache = source.createAtRestHistorySourceCache({ now })
  const lookup = createCodexRolloutProofLookup(cache, now)

  const rollout = {
    async run(input: StructuredAgentSessionGoneRun, advance?: Advance): Promise<boolean> {
      const committedAt = advance?.committedAt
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
        return false
      }
      const threadId = head.nativeId
      const sessionsDir = join(home, 'sessions')
      const cursor = journal.cursor()
      const identity = (incarnation: number | string) =>
        source.buildAtRestHistoryIdentityKey({
          sessionId: record.sessionId,
          runtime: `${record.location.executionHostId}:${record.location.wslDistro ?? ''}`,
          provider: record.provider,
          home,
          head: threadId,
          incarnation,
          epoch: cursor.epoch
        })
      const identityKey = identity(advance ? `idle:${record.currentFence}` : record.currentFence)
      const deadline = Date.now() + timeoutMs
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('at-rest-deadline')), timeoutMs)
      timer.unref?.()
      const signal = input.signal
        ? AbortSignal.any([input.signal, controller.signal])
        : controller.signal
      const ctx = { signal, assertCurrent }
      const token = cache.begin(record.sessionId, identityKey)
      try {
        signal.throwIfAborted()
        assertCurrent?.()
        const proof = await lookup.probe({
          sessionsDir,
          threadId,
          token,
          ctx,
          boundary: boundaryOf(cursor),
          committedAt,
          maxBytes,
          hint: advance
            ? options.livePath?.(record.sessionId)
            : cache.cachedPath(
                record.sessionId,
                identity(`idle:${record.ownerObservation.deathEvidence?.ownerFence}`)
              )
        })
        if (!proof) {
          return false
        }
        const current = async (s: AbortSignal) => {
          const re = await cache.statAdmittedFile(proof.transcriptPath, s, assertCurrent)
          return re.kind === 'found' && source.isAtRestHistoryProofEqual(re.proof, proof)
        }
        let advanced = false
        let sourceChanged = false,
          hasParent = false,
          declined = false
        const outcome = await catchUp.runHistoryCatchUp({
          agentName: 'Codex',
          scope: 'codex-at-rest-history',
          sessionId: record.sessionId,
          sink: createAtRestHistorySink(journal, record.currentFence, async () => {
            const ok = await current(signal)
            sourceChanged ||= !ok
            return ok
          }),
          signal,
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
              onParent: () => (hasParent = true),
              onDecline: () => (declined = true)
            })
            check()
            const suffix = turns ? rolloutRead.selectCodexAtRestSuffixTurns(turns, view) : null
            if (!turns || !suffix) {
              declined ||= turns !== null
              return null
            }
            if (committedAt !== undefined) {
              // The suffix includes the saved boundary for late items. Only a new turn can retire a lease.
              advanced = suffix.some(
                (t) =>
                  t.id !== view.latest &&
                  !view.known.has(t.id) &&
                  t.status === 'completed' &&
                  t.completedAt !== undefined &&
                  t.completedAt * 1000 > committedAt &&
                  selectCodexHistoryTurn(t, view)
              )
              if (!advanced) {
                return []
              }
            }
            if (!suffix.length) {
              return []
            }
            const staging = createCodexHistoryImportPlan({
              sessionId: record.sessionId,
              threadId,
              epoch: history.cursor().epoch,
              reads: history.reads,
              appendOnlyTurn: view.latest ?? undefined,
              nativePromptKeys: view.nativePromptKeys,
              outsideNotice:
                view.hasRows && !view.endedOutside
                  ? catchUp.continuedOutsideNotice(false)
                  : undefined,
              check
            })
            try {
              for (const item of suffix) {
                const turn = { ...item, threadId, items: [...item.items.values()] }
                if (selectCodexHistoryTurn(turn, view)) {
                  await staging.restore(turn)
                  staging.completeTurn()
                }
                await yieldTurn()
              }
              const plan = staging.finish()
              if (advance) {
                return plan ? [] : null
              }
              return plan ? { ...plan, expectedCursor: view.physicalCursor } : []
            } catch (error) {
              declined ||= error instanceof Error && OVER_CAPS.has(error.message)
              throw error
            } finally {
              staging.dispose()
            }
          }
        })
        if (advanced && outcome === 'checked') {
          if (!(await current(signal)) || !token.isAlive()) {
            return false
          }
          // Reuse only the admitted path after retirement. A proof never certifies an import.
          cache.recordDeclined(token, { proof, ...ctx })
          advance?.onRevalidate?.(async (signal) => {
            if (
              !(await current(signal)) ||
              (await lookup.promoteTwin(sessionsDir, proof, { signal, assertCurrent }, true))
            ) {
              return false
            }
            if (!hasParent) {
              return true
            }
            const again = { ...input, signal }
            return (
              (await rollout.run(again, { ...again, committedAt: advance.committedAt })) &&
              (await current(signal))
            )
          })
          return true
        }
        if (outcome === 'committed' || outcome === 'checked') {
          const boundary = boundaryOf(journal.cursor())
          cache.commitClean(token, { proof, boundary, offset: proof.size, ...ctx })
        } else if (declined && !sourceChanged && !signal.aborted) {
          // The child's stamp cannot prove an inherited prefix is still invalid.
          if (hasParent) {
            cache.recordMissing(token, ctx)
          } else {
            cache.recordDeclined(token, { proof, boundary: boundaryOf(cursor), ...ctx })
          }
        }
        return false
      } finally {
        token.finish()
        clearTimeout(timer)
      }
    }
  }
  return {
    async reconcile(input: StructuredAgentSessionGoneRun) {
      await rollout.run(input)
    },
    async proveAdvance(input: Advance) {
      return (
        Number.isFinite(input.committedAt) && input.committedAt > 0 && rollout.run(input, input)
      )
    },
    forget: (sessionId: string) => cache.forget(sessionId),
    clear: () => cache.clear(),
    get cacheSize() {
      return cache.size
    }
  }
}
