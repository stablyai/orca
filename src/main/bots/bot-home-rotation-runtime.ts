import { sameJournalCursor } from '../native-chat/agent-session-journal/replay/journal-cursor'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { saveHomeSummary, type HomeSummarySource } from './bot-home-summary'
import { HomeRotationReads } from './bot-home-rotation-reads'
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
import { automaticHomeReplacement } from './automatic-home-replacement'
import { botHomeFolder, localBotHomeFilesystem } from './workspaces/bot-home'
import { isHostShuttingDown } from '../host/host-shutdown-state'

const ticking = new WeakSet<OrcaRuntimeService>()
const rotationReads = new WeakMap<Bot, HomeRotationReads>()

async function checkpoint(
  runtime: OrcaRuntimeService,
  bot: Bot,
  sessionIds: readonly string[]
): Promise<void> {
  const items = await runtime.parts.bots.botItems.existingStore()
  const listed = items ? await items.openInChats(bot.id, sessionIds, 20) : { items: [], total: 0 }
  const text = [
    '# Home rotation checkpoint',
    '',
    `Captured ${new Date().toISOString()} before rotating Home.`,
    'Items and the old conversation remain authoritative; this is a bounded index, not a transcript summary.',
    ...(listed?.items ?? []).map(
      (item) =>
        `- #${item.number} (${item.status}): ${redactSecretLike(item.title)
          .replace(/[\r\n]/g, ' ')
          .slice(0, 200)}`
    ),
    ...(listed && listed.total > listed.items.length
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
}

/** One pass on the existing automation tick; durable Home creation times consume daily slots. */
export async function tickBotHomeRotation(runtime: OrcaRuntimeService): Promise<void> {
  if (ticking.has(runtime) || !runtime.parts.bots.records.enabled() || isHostShuttingDown()) {
    return
  }
  const candidates = runtime.parts.bots.records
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
      try {
        const policy = candidate.homeRotation
        const expected = candidate.chatSessionId
        if (!policy || !expected) {
          continue
        }
        const generation = power.epoch()
        const allowed = () => {
          const current = runtime.parts.bots.records.list().find((bot) => bot.id === candidate.id)
          return (
            !isHostShuttingDown() &&
            runtime.parts.bots.records.enabled() &&
            current === candidate &&
            !current?.paused &&
            current?.chatSessionId === expected &&
            current.homeRotation === policy &&
            power.epoch() === generation &&
            power.settled()
          )
        }
        let liveSessionId = expected
        let summaryCursor: AgentJournalCursor | null = null
        let requested: HomeSummarySource | null = null
        let cachedReads = rotationReads.get(candidate)
        if (!cachedReads) {
          cachedReads = new HomeRotationReads()
          rotationReads.set(candidate, cachedReads)
        }
        const cached = cachedReads
        const chats = runtimeBotChats(
          runtime,
          automaticHomeReplacement(runtime, {
            admit: allowed,
            liveSessionId: () => liveSessionId,
            summaryCursor: () => summaryCursor
          })
        )
        await chats.resetWhen(candidate.id, expected, async () => {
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
          liveSessionId = resolved.sessionId
          if (host.reads.subscriberCount(liveSessionId) > 0) {
            return false
          }
          const reads = await host.journalReads(liveSessionId)
          if (
            !(await cached.reason(
              liveSessionId,
              policy,
              resolved.record.createdAt,
              reads,
              Date.now()
            ))
          ) {
            return false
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
            if (
              prepared?.bot === candidate &&
              prepared.source.sessionId === liveSessionId &&
              sameJournalCursor(prepared.source.cursor, cursor)
            ) {
              const current = async () =>
                allowed() && sameJournalCursor(prepared.source.cursor, await reads.cursor())
              await saveHomeSummary(
                runtime.parts.bots.records.memory,
                localBotHomeFilesystem,
                candidate.id,
                botHomeFolder(candidate),
                prepared.runSessionId,
                prepared.text,
                current
              )
              summaryCursor = prepared.source.cursor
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
          if (policy.setting.saveOpenItems) {
            await checkpoint(runtime, candidate, resolved.lineage)
          }
          return allowed()
        })
        if (requested) {
          prepareHomeSummary(runtime, candidate, requested, allowed)
        }
      } catch (error) {
        console.warn(
          '[bots] Home rotation deferred:',
          candidate.id,
          error instanceof Error ? redactSecretLike(error.message).slice(0, 240) : 'unknown'
        )
      }
    }
  } finally {
    ticking.delete(runtime)
  }
}
