import { join } from 'node:path'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '../../shared/bot-types'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { type BotHomeFilesystem, botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { appendBotBoundProjectInstructions } from './bot-project-session-context'
import { botSessionInstructions } from './bot-session-instructions'
import type { BotTurnContext } from './bot-turn-context'
import { botTurnFingerprint } from './bot-turn-memory-update'

type LaunchedSoulState = {
  botId: string
  fingerprint: string
  eachStart: boolean
  delivered: boolean
}

/** Tracks each bot session's launched SOUL.md fingerprint and detects trusted on-disk changes. */
export function createBotLaunchInstructionsTracker(
  botOfRecord: (record: AgentSessionRecord) => Bot | null,
  botById: (botId: string) => Bot | undefined,
  store: () => Parameters<typeof appendBotBoundProjectInstructions>[2],
  turnContext: BotTurnContext,
  homeFs: Pick<BotHomeFilesystem, 'readText' | 'fileMissing'> = localBotHomeFilesystem
) {
  const launchedSoul = new BoundedMap<string, LaunchedSoulState>({ maxEntries: 2_000 })

  return {
    resolveSessionInstructions: async (
      record: AgentSessionRecord,
      launchDirectory: string,
      linkedSkills: string | null,
      eachStart: boolean
    ): Promise<string | null> => {
      const bot = botOfRecord(record)
      launchedSoul.delete(record.sessionId)
      const base = await botSessionInstructions(
        {
          ...turnContext,
          launched: (sessionId, botId, folder, files, delivered, orcaRules, resumed) => {
            launchedSoul.set(sessionId, {
              botId,
              fingerprint: botTurnFingerprint(files.soul),
              eachStart,
              delivered
            })
            turnContext.launched(sessionId, botId, folder, files, delivered, orcaRules, resumed)
          }
        },
        bot ? [bot] : [],
        { ...record, instructionsEachStart: eachStart },
        launchDirectory,
        linkedSkills,
        homeFs
      )
      return appendBotBoundProjectInstructions(base, bot, store())
    },
    launchInstructionsChanged: async (sessionId: string): Promise<boolean> => {
      const launched = launchedSoul.get(sessionId)
      if (!launched || !launched.eachStart || !launched.delivered) {
        return false
      }
      const bot = botById(launched.botId)
      if (!bot) {
        return false
      }
      const soulPath = join(botHomeFolder(bot), 'SOUL.md')
      try {
        const soul = await homeFs.readText(soulPath)
        if (soul === null && !(await homeFs.fileMissing(soulPath))) {
          return false
        }
        return botTurnFingerprint(soul) !== launched.fingerprint
      } catch {
        return false
      }
    }
  }
}
