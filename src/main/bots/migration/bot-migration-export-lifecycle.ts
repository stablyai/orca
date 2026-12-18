// Source-side bot migration completion, abort/restore, and retired copy deletion.
import type { Bot } from '../../../shared/bot-types'
import type {
  BotMoveAbortParams,
  BotMoveFinalizeParams
} from '../../../shared/rpc-contract/bots-move-params'
import type { BotController } from '../bot-controller'
import { createBotControllerMigration } from './bot-controller-migration'
import { resolveMigrationJournal, type MigrationHostRuntime } from './bot-migration-host-info'

export type BotMigrationLifecycleRuntime = MigrationHostRuntime & {
  bots: Pick<BotController, 'assertEnabled' | 'list' | 'deps' | 'serialize' | 'delete'>
}

function requireLifecycleBot(runtime: BotMigrationLifecycleRuntime, botId: string): Bot {
  runtime.bots.assertEnabled()
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}

export async function finalizeBotMoveSource(
  runtime: BotMigrationLifecycleRuntime,
  params: BotMoveFinalizeParams
): Promise<{ retiredAt: number; alreadyRetired: boolean }> {
  const journal = resolveMigrationJournal(runtime)
  const botMig = createBotControllerMigration(runtime.bots)
  return journal.serialize(async () => {
    const entry = await journal.getSource(params.moveId)
    if (!entry || entry.sourceBotId !== params.botId) {
      throw new Error('Source move reservation not found.')
    }
    if (entry.phase === 'aborted') {
      throw new Error('Source move was already aborted and cannot be finalized.')
    }
    if (entry.phase === 'moved' && entry.retiredAt !== undefined) {
      return { retiredAt: entry.retiredAt, alreadyRetired: true }
    }
    if (entry.phase !== 'snapshot-ready' || !entry.manifestDigest) {
      throw new Error('Source move snapshot was not published and cannot be retired.')
    }
    const currentBot = runtime.bots.list().find((b) => b.id === params.botId)
    if (currentBot?.move && currentBot.move.moveId !== params.moveId) {
      throw new Error('Bot belongs to a newer move reservation and cannot be finalized here.')
    }
    if (entry.manifestDigest !== params.manifestDigest) {
      throw new Error('Migration manifest digest mismatch during finalization.')
    }
    if (entry.destinationInstallationId !== params.destinationInstallationId) {
      throw new Error('Destination computer identity mismatch during finalization.')
    }
    const retiredAt = Date.now()
    await botMig.applyMoveState(params.botId, (current) => ({
      paused: true,
      move: {
        phase: 'moved',
        moveId: params.moveId,
        peerInstallationId: params.destinationInstallationId,
        peerComputerName: params.destinationComputerName,
        sourceBotId: params.botId,
        destinationBotId: params.destinationBotId,
        sourceWasPaused: entry.sourceWasPaused,
        startedAt: current.move?.startedAt ?? entry.startedAt,
        updatedAt: retiredAt,
        completedAt: retiredAt
      }
    }))
    await journal.cleanupDir(entry.snapshotDir)
    await journal.saveSource({
      ...entry,
      phase: 'moved',
      destinationBotId: params.destinationBotId,
      committedAt: params.committedAt,
      retiredAt,
      chunkIndex: {},
      updatedAt: retiredAt
    })
    return { retiredAt, alreadyRetired: false }
  })
}

export async function abortBotMoveSource(
  runtime: BotMigrationLifecycleRuntime,
  params: BotMoveAbortParams
): Promise<{ restored: boolean }> {
  const journal = resolveMigrationJournal(runtime)
  const botMig = createBotControllerMigration(runtime.bots)
  return journal.serialize(async () => {
    const entry = await journal.getSource(params.moveId)
    if (!entry || entry.phase === 'aborted') {
      return { restored: false }
    }
    if (entry.phase === 'moved') {
      throw new Error('Move already finalized; cannot restore original after retirement.')
    }
    await journal.cleanupDir(entry.snapshotDir)
    const bot = runtime.bots.list().find((b) => b.id === entry.sourceBotId)
    if (bot && bot.move?.moveId === entry.moveId) {
      await botMig.applyMoveState(bot.id, () => ({
        paused: entry.sourceWasPaused,
        move: entry.previousMove
      }))
    }
    await journal.saveSource({
      ...entry,
      phase: 'aborted',
      chunkIndex: {},
      error: params.reason,
      updatedAt: Date.now()
    })
    return { restored: true }
  })
}

export async function deleteMovedSourceBot(
  runtime: BotMigrationLifecycleRuntime,
  params: { botId: string; confirmBotName: string }
): Promise<{ deleted: boolean }> {
  const bot = requireLifecycleBot(runtime, params.botId)
  if (bot.move?.phase !== 'moved') {
    throw new Error('Only a retired moved bot can be deleted with this confirmation.')
  }
  if (bot.name !== params.confirmBotName) {
    throw new Error(`Bot name confirmation did not match "${bot.name}".`)
  }
  return createBotControllerMigration(runtime.bots).deleteRetiredSource(bot.id, true)
}
