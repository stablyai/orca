import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'

export type AgentHookNoticeApi = {
  onNotice: (callback: (notice: AgentHookNotice) => void) => () => void
}
