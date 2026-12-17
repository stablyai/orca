import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { openBotSwitchJournal } from '../../../bots/bot-switch-journal'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'

export function recoverBotSwitch(
  store: AgentSessionRecordStore,
  directory: string,
  committed?: (bot: string) => string | undefined,
  isBotHome?: (workspaceId: string) => boolean
): Promise<void> {
  return openBotSwitchJournal(
    store,
    directory,
    committed,
    (id) => {
      // Startup can finish while a journal retry is still pending. Resolve at publication
      // time so a retry can refresh saved and live chats, but never another profile's host.
      const host = getStructuredAgentSessionHost()
      if (host?.deps.store === store) {
        return host.publishBotSwitchStatus(id)
      }
    },
    (id) => {
      if (isBotGroupMemberSession(id)) {
        return true
      }
      const record = store.getRecord(id)
      if (!record) {
        return false
      }
      return isBotHome?.(record.location.workspaceId) ?? record.location.workspaceKind === 'folder'
    }
  )
}
