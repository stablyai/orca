// The old bot's reminder: 7 days without a question, its owner hears it can go, and again every 7
// days until they delete it or keep it.
import { nextBotMove, oldBotReminderDue } from '../../../shared/bots/moving/bot-move'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { runtimeBotOwnerNotice } from '../automations/bot-could-not-finish'
import { botOwnerNoticeText } from '../core/bot-owner-notice-copy'

/** Read on the reader thread; the reminder runs on the runtime's loop. */
function lastQuestionAt(runtime: OrcaRuntimeService, botId: string): Promise<number | undefined> {
  return orchestrationReader().read(runtime.getOrchestrationDb(), 'lastQuestionToBotAt', { botId })
}

export async function remindAboutOldBots(
  runtime: OrcaRuntimeService,
  now = Date.now()
): Promise<void> {
  for (const bot of runtime.bots.list()) {
    const asked = bot.move?.role === 'old' ? await lastQuestionAt(runtime, bot.id) : undefined
    const move =
      asked !== undefined && asked > (bot.move?.lastQuestionAt ?? 0)
        ? nextBotMove(bot.move, { kind: 'question', at: asked })
        : bot.move
    if (asked !== undefined && move !== bot.move && !oldBotReminderDue(move, now)) {
      // Applied to the move as saved now: a pack or cancel since the read is never undone.
      await runtime.bots.update(bot.id, (current) =>
        current.move?.role === 'old' && asked > (current.move.lastQuestionAt ?? 0)
          ? { move: nextBotMove(current.move, { kind: 'question', at: asked }) ?? null }
          : {}
      )
      continue
    }
    if (!oldBotReminderDue(move, now)) {
      continue
    }
    // Marked first: a notice that fails is better skipped once than sent every minute. Rechecked on
    // the move as saved now, and then for a new question: a keep, a cancel or a question since the
    // list read sends nothing.
    let reminded = false
    await runtime.bots.update(bot.id, (current) => {
      const quiet =
        asked !== undefined && asked > (current.move?.lastQuestionAt ?? 0)
          ? nextBotMove(current.move, { kind: 'question', at: asked })
          : current.move
      if (!oldBotReminderDue(quiet, now)) {
        return null
      }
      reminded = true
      return { move: nextBotMove(quiet, { kind: 'reminded', at: now }) ?? null }
    })
    if (!reminded || (await lastQuestionAt(runtime, bot.id)) !== asked) {
      continue
    }
    runtimeBotOwnerNotice(runtime).notify({
      id: `bot-move-old:${bot.id}`,
      title: botOwnerNoticeText('oldBotQuiet', { bot: bot.name }),
      body: botOwnerNoticeText('oldBotDelete', {}),
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId)
    })
  }
}
