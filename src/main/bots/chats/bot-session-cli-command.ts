// The Orca CLI name a session's launch gave its agent, for the notes its later turns carry.
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOrcaCliCommand } from '../turns/bot-orca-cli-command'

export function botSessionCliCommand(sessionId: string): string {
  const record = readAgentSessionRecordStore()?.getRecord(sessionId)
  return botOrcaCliCommand(record?.provider, record?.location)
}
