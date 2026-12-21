import {
  AGENT_HOOK_NOTICE_CHANNEL,
  type AgentHookNotice
} from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { PreloadApi } from '../../api-types'
import { subscribeToIpc } from '../subscribe-to-ipc'

export const agentHookNoticeApi = {
  onNotice: (callback) =>
    subscribeToIpc(AGENT_HOOK_NOTICE_CHANNEL, (_event, notice: AgentHookNotice) => callback(notice))
} satisfies PreloadApi['agentHookNotice']
