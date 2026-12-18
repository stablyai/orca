// Source-side bot migration engine: preflight, prepare, finalize, abort, and retired source delete.

import type { Bot } from '../../../shared/bot-types'
import type {
  BotMovePreflightResult,
  BotMovePrepareParams
} from '../../../shared/rpc-contract/bots-move-params'
import type { BotController } from '../bot-controller'
import type { BotLookAroundStore } from '../bot-look-around-store'
import { botHomeFolder } from '../bot-home'
import { createBotControllerMigration } from './bot-controller-migration'
import {
  abortBotMoveSource,
  deleteMovedSourceBot,
  finalizeBotMoveSource
} from './bot-migration-export-lifecycle'
import {
  collectBotQuiescenceBlockers,
  isBotMoveFenced,
  stopBotActiveWorkForMove,
  type QuiescenceRuntime
} from './bot-migration-fence'
import {
  resolveHostMigrationSummary,
  resolveMigrationJournal,
  type MigrationHostRuntime
} from './bot-migration-host-info'
import { scanBotHomeForMigration } from './bot-migration-home-transfer'
import {
  collectMigrationBotSessionIds,
  collectSessionWorkspaces,
  readMigrationBotToolsSummary,
  resolveMigrationRecordStore,
  type ExportBundleDiscoveryRuntime
} from './bot-migration-export-bundle'
import { readBotMoveChunkSource, snapshotBotMoveSource } from './bot-migration-export-snapshot'
import {
  collectBotLinkedWorkspaces,
  type WorkspaceMigrationRuntime
} from './bot-migration-workspaces'

export {
  abortBotMoveSource,
  deleteMovedSourceBot,
  finalizeBotMoveSource,
  readBotMoveChunkSource,
  snapshotBotMoveSource
}

export type BotMigrationSourceRuntime = MigrationHostRuntime &
  WorkspaceMigrationRuntime &
  ExportBundleDiscoveryRuntime &
  QuiescenceRuntime & {
    bots: Pick<BotController, 'assertEnabled' | 'list' | 'deps' | 'serialize' | 'delete' | 'memory'>
    lookAround: Pick<BotLookAroundStore, 'get'>
  }

function resolveBotHomeDir(runtime: BotMigrationSourceRuntime, bot: Pick<Bot, 'folder'>): string {
  return runtime.overrideBotsRoot
    ? botHomeFolder(bot, runtime.overrideBotsRoot)
    : botHomeFolder(bot)
}

function requireBot(runtime: BotMigrationSourceRuntime, botId: string): Bot {
  runtime.bots.assertEnabled()
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}

/** Collects host facts, quiescence state, home safety scan, and workspace inventory for preflight UI/CLI. */
export async function preflightBotMoveSource(
  runtime: BotMigrationSourceRuntime,
  botId: string
): Promise<BotMovePreflightResult> {
  const bot = requireBot(runtime, botId)
  const host = await resolveHostMigrationSummary(runtime)
  const homeScan = await scanBotHomeForMigration(resolveBotHomeDir(runtime, bot))
  const quiescenceBlockers = await collectBotQuiescenceBlockers(runtime, bot)
  const recordStore = await resolveMigrationRecordStore(runtime)
  const sessionIds = await collectMigrationBotSessionIds(runtime, bot, recordStore)
  const extraWorkspaces = collectSessionWorkspaces(recordStore, sessionIds)
  const linkedWorkspaces = collectBotLinkedWorkspaces(
    runtime,
    bot,
    host.computerName,
    extraWorkspaces
  )
  const botTools = await readMigrationBotToolsSummary(resolveBotHomeDir(runtime, bot))
  const hostMcpServerNames = [
    ...(bot.hostMcpServers ? ['Host MCP servers (host configuration)'] : []),
    ...botTools.serverNames
  ]
  const activeMove =
    (await resolveMigrationJournal(runtime).listViews({ botId })).find(
      (entry) => entry.role === 'source'
    ) ?? null

  return {
    host,
    bot: {
      id: bot.id,
      name: bot.name,
      agent: bot.agent,
      paused: bot.paused,
      projectId: bot.projectId ?? null,
      skillProjects: [...(bot.skillProjects ?? [])],
      hasGitHub: Boolean(bot.github),
      hasGoogle: Boolean(bot.google || (bot.googleAccounts?.length ?? 0) > 0),
      slackCount: bot.slackApps?.length ?? (bot.slack ? 1 : 0),
      linearCount: bot.linearWorkspaces?.length ?? (bot.linear ? 1 : 0),
      discordCount: bot.discordServers?.length ?? 0,
      telegramCount: bot.telegramBots?.length ?? 0,
      larkCount: bot.larkApps?.length ?? 0,
      hostMcpServerNames,
      hasProjectSecretGrants: (bot.projectSecretGrants?.length ?? 0) > 0
    },
    activeMove,
    quiescenceBlockers,
    linkedWorkspaces,
    unsafeHomeEntries: homeScan.unsafeEntries
  }
}

/** Validates destination pairing, stops/checks active work, and durably freezes source (`paused-moving`). */
export async function prepareBotMoveSource(
  runtime: BotMigrationSourceRuntime,
  params: BotMovePrepareParams
): Promise<{
  moveId: string
  host: Awaited<ReturnType<typeof resolveHostMigrationSummary>>
  quiescenceBlockers: Awaited<ReturnType<typeof collectBotQuiescenceBlockers>>
}> {
  const journal = resolveMigrationJournal(runtime)
  const botMig = createBotControllerMigration(runtime.bots)
  return journal.serialize(async () => {
    const bot = requireBot(runtime, params.botId)
    const host = await resolveHostMigrationSummary(runtime)
    if (host.installationId === params.destinationInstallationId) {
      throw new Error('Cannot move a bot to the same computer.')
    }
    const existingJournal = await journal.getSource(params.moveId)
    if (existingJournal) {
      if (existingJournal.phase === 'aborted') {
        throw new Error('This move reservation was already aborted. Start a new move instead.')
      }
      if (existingJournal.phase === 'moved') {
        throw new Error('This move reservation has already completed.')
      }
      if (
        existingJournal.sourceBotId !== bot.id ||
        existingJournal.destinationInstallationId !== params.destinationInstallationId
      ) {
        throw new Error('This move ID already belongs to another migration.')
      }
      const blockers = await collectBotQuiescenceBlockers(runtime, bot)
      return { moveId: existingJournal.moveId, host, quiescenceBlockers: blockers }
    }
    if (isBotMoveFenced(bot)) {
      throw new Error(`${bot.name} already has an active or completed migration on this computer.`)
    }

    const now = Date.now()
    const sourceWasPaused = bot.paused
    const previousMove = bot.move
    const abortedSourceEntry = (reason: string) => ({
      moveId: params.moveId,
      phase: 'aborted' as const,
      sourceBotId: bot.id,
      sourceWasPaused,
      ...(previousMove ? { previousMove } : {}),
      sourceInstallationId: host.installationId,
      destinationInstallationId: params.destinationInstallationId,
      destinationComputerName: params.destinationComputerName,
      snapshotDir: journal.sourceSnapshotDir(params.moveId),
      chunkIndex: {},
      error: reason,
      startedAt: now,
      updatedAt: Date.now()
    })

    // Persist the source reservation before fencing the bot so a crash never strands a fenced bot without a record.
    await journal.saveSource({
      ...abortedSourceEntry(''),
      phase: 'paused-moving',
      error: undefined,
      updatedAt: now
    })

    try {
      await botMig.applyMoveState(bot.id, () => ({
        paused: true,
        move: {
          phase: 'paused-moving',
          moveId: params.moveId,
          peerInstallationId: params.destinationInstallationId,
          peerComputerName: params.destinationComputerName,
          sourceBotId: bot.id,
          destinationBotId: bot.id,
          sourceWasPaused,
          startedAt: now,
          updatedAt: now
        }
      }))

      const blockers = params.stopActiveWork
        ? await stopBotActiveWorkForMove(runtime, bot)
        : await collectBotQuiescenceBlockers(runtime, bot)

      if (blockers.length > 0) {
        await botMig.applyMoveState(bot.id, () => ({
          paused: sourceWasPaused,
          move: previousMove
        }))
        await journal.saveSource(abortedSourceEntry('Blocked by active work'))
        return { moveId: params.moveId, host, quiescenceBlockers: blockers }
      }
    } catch (error) {
      await botMig
        .applyMoveState(bot.id, () => ({ paused: sourceWasPaused, move: previousMove }))
        .catch(() => undefined)
      await journal
        .saveSource(abortedSourceEntry(error instanceof Error ? error.message : String(error)))
        .catch(() => undefined)
      throw error
    }
    return { moveId: params.moveId, host, quiescenceBlockers: [] }
  })
}
