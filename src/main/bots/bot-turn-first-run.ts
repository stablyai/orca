// A new bot's first run in a chat: which rules its turn carries, from SOUL.md as the turn starts.
import { join } from 'node:path'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isStarterSoul } from '../../shared/bot-soul'
import { isProposalSoul } from '../../shared/bots/bot-proposal'
import type { BotHomeFilesystem } from './bot-home'
import {
  BOT_APPEND_FIRST_RUN_RULES,
  BOT_FIRST_RUN_RULES,
  botFirstRunRulesForCli
} from './bot-first-run-rules'
import type { BotFirstRun } from './bot-turn-context-types'
import type { BotTurnGiven } from './bot-turn-given'

export function carriesBotFirstRunRules(
  message: Pick<AgentJournalMessageItem, 'from' | 'memorySource' | 'origin'>
): boolean {
  return (
    !message.from &&
    !message.memorySource &&
    message.origin !== 'connector' &&
    message.origin !== 'automation-run' &&
    message.origin !== 'restart-continuation'
  )
}

/** Null outside first run. `soul`: SOUL.md as the turn read it; null when the read failed. The bot
 *  may write it only when it is confirmed missing or still as Orca seeded it. Any other file, or one
 *  that could not be read, may be the owner's and gets the append-only rule. */
export async function botTurnFirstRunRules(
  fs: Partial<Pick<BotHomeFilesystem, 'fileMissing'>>,
  firstRun: Pick<BotFirstRun, 'active'>,
  sessionId: string,
  entry: Pick<BotTurnGiven, 'botId' | 'folder' | 'orcaRules'>,
  soul: string | null
): Promise<string | null> {
  if (!firstRun.active(entry.botId, sessionId)) {
    return null
  }
  const writable =
    soul === null
      ? (await fs.fileMissing?.(join(entry.folder, 'SOUL.md'))) === true
      : isStarterSoul(soul) || isProposalSoul(soul)
  const cliCommand = entry.orcaRules.cliCommand
  if (!cliCommand) {
    return writable ? BOT_FIRST_RUN_RULES : BOT_APPEND_FIRST_RUN_RULES
  }
  const rules = botFirstRunRulesForCli(cliCommand)
  return writable ? rules.writable : rules.append
}
