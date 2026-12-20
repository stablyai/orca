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
  fingerprint: string | null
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
      eachStart: boolean,
      options?: {
        readOnly?: boolean
        deferCommit?: (commit: (fresh: boolean) => void) => void
      }
    ): Promise<string | null> => {
      const bot = botOfRecord(record)
      let pendingState: LaunchedSoulState | null = null
      let pendingRecordedSoul: string | null = null
      const bufferedTurnContextCalls: ((fresh: boolean, restoreTurnContext: boolean) => void)[] = []
      const base = await botSessionInstructions(
        options?.readOnly
          ? { launched: () => {}, linkedSkillsLaunched: () => {} }
          : {
              ...turnContext,
              launched: (
                sessionId,
                botId,
                folder,
                files,
                delivered,
                orcaRules,
                resumed,
                recordedKeys
              ) => {
                pendingState = {
                  botId,
                  fingerprint: botTurnFingerprint(files.soul),
                  eachStart,
                  delivered
                }
                pendingRecordedSoul = recordedKeys?.soul ?? null
                if (options?.deferCommit) {
                  bufferedTurnContextCalls.push((fresh, restoreTurnContext) => {
                    if (fresh) {
                      turnContext.launched(
                        sessionId,
                        botId,
                        folder,
                        files,
                        delivered,
                        orcaRules,
                        resumed,
                        recordedKeys
                      )
                    } else if (restoreTurnContext) {
                      turnContext.launched(
                        sessionId,
                        botId,
                        folder,
                        files,
                        false,
                        { ...orcaRules, delivered: false, rebuilt: false },
                        true,
                        recordedKeys
                      )
                    }
                  })
                } else {
                  turnContext.launched(
                    sessionId,
                    botId,
                    folder,
                    files,
                    delivered,
                    orcaRules,
                    resumed,
                    recordedKeys
                  )
                }
              },
              linkedSkillsLaunched: (sessionId, nextLinkedSkills, delivered) => {
                if (options?.deferCommit) {
                  bufferedTurnContextCalls.push((fresh, restoreTurnContext) => {
                    if (fresh) {
                      turnContext.linkedSkillsLaunched(sessionId, nextLinkedSkills, delivered)
                    } else if (restoreTurnContext) {
                      turnContext.linkedSkillsLaunched(sessionId, nextLinkedSkills, false)
                    }
                  })
                } else {
                  turnContext.linkedSkillsLaunched(sessionId, nextLinkedSkills, delivered)
                }
              }
            },
        bot ? [bot] : [],
        { ...record, instructionsEachStart: eachStart },
        launchDirectory,
        linkedSkills,
        homeFs
      )
      if (!options?.readOnly) {
        const commit = (fresh: boolean) => {
          const restoreTurnContext = !fresh && !turnContext.launchedInstructions?.(record.sessionId)
          for (const flush of bufferedTurnContextCalls) {
            flush(fresh, restoreTurnContext)
          }
          if (fresh) {
            if (pendingState) {
              launchedSoul.set(record.sessionId, pendingState)
            } else {
              launchedSoul.delete(record.sessionId)
            }
          } else if (
            !launchedSoul.has(record.sessionId) &&
            pendingState?.eachStart &&
            pendingState.delivered
          ) {
            launchedSoul.set(record.sessionId, {
              botId: pendingState.botId,
              fingerprint: pendingRecordedSoul,
              eachStart: true,
              delivered: true
            })
          }
        }
        if (options?.deferCommit) {
          options.deferCommit(commit)
        } else {
          commit(true)
        }
      }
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
