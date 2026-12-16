import { isLegacySharedCodexHome } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { join, dirname } from 'node:path'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import * as handles from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { pendingAgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { isNativeLocalLocation as supportsCodexStructuredLocation } from '../../../../shared/execution-host/execution-host'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import * as catchUp from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { StructuredAgentSessionGoneRun } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import * as source from '../../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { selectCodexHistoryTurn } from '../../structured/threads/codex-structured-thread-history-pages'
import * as twin from '../rollouts/codex-rollout-compressed-twin'
import { findSingleHomeRollout } from '../rollouts/codex-store-rollout'
import { createCodexHistoryImportPlan } from './codex-history-import-plan'
import { readCodexHistoryJournalView } from './codex-history-journal-view'
import * as rolloutRead from './codex-at-rest-history-read'

const OVER_CAPS = new Set(['history-workspace-too-large', 'too-large'])

type RunCtx = { signal: AbortSignal; assertCurrent?: () => void }
type Options = {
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

  return {
    async reconcile(input: StructuredAgentSessionGoneRun) {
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
      const signal = input.signal
        ? AbortSignal.any([input.signal, controller.signal])
        : controller.signal
      const ctx = { signal, assertCurrent }
      const token = cache.begin(record.sessionId, identityKey)
      try {
        signal.throwIfAborted()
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
        nextTwinCheck.set(
          proof,
          probed.kind === 'changed'
            ? (nextTwinCheck.get(probed.previousProof) ?? 0)
            : now() + source.AT_REST_HISTORY_NEGATIVE_COOLDOWN_MS
        )
        const prevClean = probed.kind === 'unchanged' ? undefined : probed.previousCleanProof
        const isTwinSwitch =
          prevClean !== undefined &&
          twin.rolloutTwinPath(prevClean.transcriptPath) === proof.transcriptPath
        if (prevClean && !isTwinSwitch && source.isAtRestHistoryProofRegressed(prevClean, proof)) {
          cache.recordDeclined(token, { proof, boundary: boundaryOf(cursor), ...ctx })
          return
        }
        let sourceChanged = false,
          hasParent = false,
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
      } finally {
        token.finish()
        clearTimeout(timer)
      }
    },
    forget: (sessionId: string) => cache.forget(sessionId),
    clear: () => cache.clear(),
    get cacheSize() {
      return cache.size
    }
  }
}
