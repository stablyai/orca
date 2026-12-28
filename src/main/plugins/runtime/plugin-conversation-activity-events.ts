import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import { isAgentSessionId } from '../../../shared/agent-session/identity/agent-session-id'
import { localPluginConversationRecord } from '../workers/host-api/plugin-conversation-record'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { PluginService } from '../plugin-service'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

let stop: (() => void) | undefined

export function installPluginConversationActivityEvents(
  service: Pick<PluginService, 'wantsEvent' | 'emitEvent'>,
  runtime: Pick<OrcaRuntimeService, 'chatTabPersonOf'> & {
    agentList: Pick<OrcaRuntimeService['agentList'], 'subscribe'>
  }
) {
  stop?.()
  const event = 'agent.conversationActivity.changed'
  let ids: Set<string> | null = new Set()
  let timer: ReturnType<typeof setTimeout> | undefined
  const visible = (id: string) =>
    localPluginConversationRecord(
      getStructuredAgentSessionHost(),
      id,
      (key) => runtime.chatTabPersonOf(key) === 'owner'
    ) !== null
  function schedule(id: string | null) {
    if (!service.wantsEvent(event) || (id !== null && ids?.has(id))) {
      return
    }
    if (id === null) {
      ids = null
    } else if (ids && isAgentSessionId(id) && visible(id)) {
      ids.add(id)
      if (ids.size > 32) {
        ids = null
      }
    } else if (ids) {
      return
    }
    timer ??= setTimeout(() => {
      const changed = ids ? Array.from(ids).filter(visible) : null
      ids = new Set()
      timer = undefined
      if (service.wantsEvent(event) && (!changed || changed.length > 0)) {
        service.emitEvent(event, { sessionIds: changed })
      }
    }, 150)
    timer.unref()
  }
  let stopJournal: (() => void) | undefined
  const bind = () => {
    stopJournal?.()
    stopJournal = getStructuredAgentSessionHost()?.observeJournalPublications.onAnySession(schedule)
    schedule(null)
  }
  const stopHost = onStructuredAgentSessionHostChanged(bind)
  bind()
  const stopUnread = runtime.agentList.subscribe((keys) => {
    if (!service.wantsEvent(event)) {
      return
    }
    if (!keys) {
      return schedule(null)
    }
    for (const key of keys) {
      const id = chatPaneKeySessionId(key)
      if (id) {
        schedule(id)
      }
    }
  })
  stop = () => {
    stopHost()
    stopJournal?.()
    stopUnread()
    clearTimeout(timer)
  }
}
