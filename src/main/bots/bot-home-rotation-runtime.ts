import { sameJournalCursor } from '../native-chat/agent-session-journal/replay/journal-cursor'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { saveHomeSummary, type HomeSummarySource } from './bot-home-summary'
import { HomeRotationReads } from './bot-home-rotation-reads'
import { resumeHomeItems, watchHomePickup } from './bot-home-resume'
import {
  homeSummaryQueue,
  expireHomeSummary,
  homeSummaryMayPrepare,
  prepareHomeSummary
} from './bot-home-summary-runtime'
import { join } from 'node:path'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { redactSecretLike } from '#shared/crash-reporting/crash-report-redaction'
import type { Bot } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { systemBackgroundRunPower } from './automations/bot-background-run-power'
import { requireStructuredHostUnlessShuttingDown } from './hosts/bot-structured-host'
import { runtimeBotChats } from './chats/bot-chat-session'
import { botHomeFolder, localBotHomeFilesystem } from './workspaces/bot-home'
import { isHostShuttingDown } from '../host/host-shutdown-state'

const ticking = new WeakSet<OrcaRuntimeService>()
const rotationReads = new WeakMap<Bot, HomeRotationReads>()

async function rotationOpenItems(
  runtime: OrcaRuntimeService,
  bot: Bot,
  sessionIds: readonly string[],
  save: boolean
): Promise<number> {
  const items = await runtime.botItems.existingStore(save)
  const listed = items
    ? await items.openInChats(bot.id, sessionIds, save ? 20 : 0)
    : { items: [], total: 0 }
  if (!save) {
    return listed.total
  }
  const text = [
    '# Home rotation checkpoint',
    '',
    `Captured ${new Date().toISOString()} before rotating Home.`,
    'Items and the old conversation remain authoritative; this is a bounded index, not a transcript summary.',
    ...listed.items.map(
      (item) =>
        `- #${item.number} (${item.status}): ${redactSecretLike(item.title)
          .replace(/[\r\n]/g, ' ')
          .slice(0, 200)}`
    ),
    ...(listed.total > listed.items.length
      ? [`${listed.total - listed.items.length} more open items are available in Orca.`]
      : []),
    ''
  ].join('\n')
  const folder = botHomeFolder(bot)
  await localBotHomeFilesystem.makeDirectory(join(folder, 'memory'))
  await localBotHomeFilesystem.replaceBytes(
    join(folder, 'memory', 'home-rotation.md'),
    Buffer.from(text)
  )
  return listed.total
}

/** One pass on the existing automation tick; durable Home creation times consume daily slots. */
export async function tickBotHomeRotation(runtime: OrcaRuntimeService): Promise<void> {
  if (ticking.has(runtime) || !runtime.bots.enabled() || isHostShuttingDown()) {
    return
  }
  const candidates = runtime.bots
    .list()
    .filter((bot) => !bot.paused && bot.chatSessionId && bot.homeRotation?.setting.on)
  expireHomeSummary(runtime, candidates)
  if (!candidates.length) {
    return
  }
  ticking.add(runtime)
  try {
    const power = systemBackgroundRunPower()
    if (!power.settled() || !(await power.checkFullWake())) {
      return
    }
    const host = await requireStructuredHostUnlessShuttingDown(runtime)
    for (const candidate of candidates) {
      let pickup: ReturnType<typeof watchHomePickup> | undefined
      try {
        const policy = candidate.homeRotation
        const expected = candidate.chatSessionId
        if (!policy || !expected) {
          continue
        }
        const generation = power.epoch()
        const allowed = () => {
          const current = runtime.bots.list().find((bot) => bot.id === candidate.id)
          return (
            !isHostShuttingDown() &&
            runtime.bots.enabled() &&
            current === candidate &&
            !current?.paused &&
            current?.chatSessionId === expected &&
            current.homeRotation === policy &&
            power.epoch() === generation &&
            power.settled()
          )
        }
        let rotationCursor: AgentJournalCursor | null = null
        let requested: HomeSummarySource | null = null
        let cachedReads = rotationReads.get(candidate)
        if (!cachedReads) {
          cachedReads = new HomeRotationReads()
          rotationReads.set(candidate, cachedReads)
        }
        const cached = cachedReads
        let resumeFrom: readonly string[] = []
        const chats = runtimeBotChats(runtime, {
          admit: allowed,
          rotationCursor: () => rotationCursor,
          onIdleHandover: (next) => {
            if (resumeFrom.length) {
              pickup = watchHomePickup(runtime, [...resumeFrom, next])
            }
          }
        })
        const next = await chats.resetWhen(candidate.id, expected, async () => {
          const resolved = resolveLineageRunningSession(
            conversationRecordReader(host.deps.store),
            expected
          )
          if (
            resolved.kind !== 'here' ||
            !allowed() ||
            !isNativeLocalLocation(resolved.record.location) ||
            resolved.record.location.workspaceId !== folderWorkspaceKey(candidate.folderWorkspaceId)
          ) {
            return false
          }
          const liveSessionId = resolved.sessionId
          if (host.reads.subscriberCount(liveSessionId) > 0) {
            return false
          }
          const reads = await host.journalReads(liveSessionId)
          const reason = await cached.reason(
            liveSessionId,
            policy,
            resolved.record.createdAt,
            reads,
            Date.now()
          )
          if (!reason) {
            return false
          }
          // An automatic pickup alone must not trigger another rotation, even after a restart.
          if (policy.setting.resumeInProgress && reason !== 'daily') {
            const prompt = (await reads.promptItem('last'))?.body
            if (prompt?.kind === 'message' && prompt.origin === 'home-rotation') {
              return false
            }
          }
          if (reason === 'context') {
            rotationCursor = cached.measuredCursor
          }
          const work = await host.currentWork(liveSessionId)
          if (
            !work ||
            work.working() ||
            work.hasActionablePrompt() ||
            !allowed() ||
            !(await power.checkFullWake())
          ) {
            return false
          }
          if (policy.setting.summarizeContext) {
            const queue = homeSummaryQueue(runtime)
            const prepared = queue.ready
            const cursor = await reads.cursor()
            if (rotationCursor && !sameJournalCursor(rotationCursor, cursor)) {
              return false
            }
            if (
              prepared?.bot === candidate &&
              prepared.source.sessionId === liveSessionId &&
              sameJournalCursor(prepared.source.cursor, cursor)
            ) {
              const current = async () =>
                allowed() && sameJournalCursor(prepared.source.cursor, await reads.cursor())
              await saveHomeSummary(
                runtime.bots.memory,
                localBotHomeFilesystem,
                candidate.id,
                botHomeFolder(candidate),
                prepared.runSessionId,
                prepared.text,
                current
              )
              rotationCursor = prepared.source.cursor
            } else {
              if (prepared?.bot === candidate) {
                queue.ready = null
              }
              if (homeSummaryMayPrepare(runtime, candidate)) {
                requested = await cached.summarySource(liveSessionId, cursor, reads, Date.now())
              }
              return false
            }
          }
          rotationCursor ??= await reads.cursor()
          const contextPercent = await cached
            .contextPercent(liveSessionId, rotationCursor, reads)
            .catch(() => undefined)
          const save = policy.setting.saveOpenItems
          const items = rotationOpenItems(runtime, candidate, resolved.lineage, save)
          // A requested checkpoint is mandatory. Receipt-only counts are best effort.
          const openItems = await (save ? items : items.catch(() => undefined))
          if (policy.setting.resumeInProgress && openItems) {
            resumeFrom = resolved.lineage
          }
          return allowed() && { sourceSessionId: liveSessionId, contextPercent, openItems }
        })
        if (next && pickup?.current()) {
          void resumeHomeItems(
            runtime,
            host,
            candidate,
            resumeFrom,
            next,
            generation,
            pickup.current
          )
            .finally(pickup.stop)
            .catch((error: unknown) =>
              console.warn(
                '[bots] Home pickup skipped:',
                candidate.id,
                error instanceof Error ? redactSecretLike(error.message).slice(0, 240) : 'unknown'
              )
            )
          pickup = undefined
        }
        if (requested) {
          prepareHomeSummary(runtime, candidate, requested, allowed)
        }
      } catch (error) {
        console.warn(
          '[bots] Home rotation deferred:',
          candidate.id,
          error instanceof Error ? redactSecretLike(error.message).slice(0, 240) : 'unknown'
        )
      } finally {
        pickup?.stop?.()
      }
    }
  } finally {
    ticking.delete(runtime)
  }
}
