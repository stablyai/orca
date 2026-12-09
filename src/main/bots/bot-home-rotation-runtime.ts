import { join } from 'node:path'
import { homeRotationReason } from '../../shared/bots/bot-home-rotation'
import { isNativeLocalLocation } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { systemBackgroundRunPower } from './bot-background-run-power'
import { requireStructuredHostUnlessShuttingDown } from './bot-structured-host'
import { runtimeBotChats } from './bot-chat-session'
import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'

const ticking = new WeakSet<OrcaRuntimeService>()

async function checkpoint(
  runtime: OrcaRuntimeService,
  bot: Bot,
  sessionIds: readonly string[]
): Promise<void> {
  const items = await runtime.botItems.existingStore()
  if (!items) {
    throw new Error('home_rotation_items_unavailable')
  }
  const listed = await items.openInChats(bot.id, sessionIds, 20)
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
  if (ticking.has(runtime) || !runtime.bots.enabled() || isHostShuttingDown()) {
    return
  }
  const candidates = runtime.bots
    .list()
    .filter((bot) => !bot.paused && bot.chatSessionId && bot.homeRotation?.setting.on)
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
        let liveSessionId = expected
        const chats = runtimeBotChats(runtime, {
          admit: allowed,
          liveSessionId: () => liveSessionId
        })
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
          const turns = policy.setting.afterTurns === null ? 0 : await reads.endedTurnCount()
          const alreadyDue = homeRotationReason(
            policy,
            resolved.record.createdAt,
            turns,
            null,
            Date.now()
          )
          const context =
            alreadyDue || policy.setting.contextTokens === null
              ? null
              : await reads.contextUsage(128)
          if (!homeRotationReason(policy, resolved.record.createdAt, turns, context, Date.now())) {
            return false
          }
          const work = await host.currentWork(liveSessionId)
          if (
            work.working() ||
            work.hasActionablePrompt() ||
            !allowed() ||
            !(await power.checkFullWake())
          ) {
            return false
          }
          if (policy.setting.saveOpenItems) {
            await checkpoint(runtime, candidate, resolved.lineage)
          }
          return allowed()
        })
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
