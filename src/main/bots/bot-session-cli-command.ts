// A bot session's own Orca CLI command, from the agent and host its session record names.
import { isBotAgent, type BotAgent } from '../../shared/bot-types'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOrcaCliCommand, DEFAULT_BOT_ORCA_CLI } from './bot-orca-cli-command'

export function botSessionCliCommand(sessionId: string, fallbackAgent?: BotAgent): string {
  const record = readAgentSessionRecordStore()?.getRecord(sessionId)
  const provider = record?.provider
  const agent = provider && isBotAgent(provider) ? provider : fallbackAgent
  return agent ? botOrcaCliCommand(agent, record?.location) : DEFAULT_BOT_ORCA_CLI
}
