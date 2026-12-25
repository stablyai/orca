import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatTurnActivity } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-activity'

/** Names the servers without blaming one: the agent does not say which it waits on. */
export function useNativeChatStartingActivity(
  mcpServers: readonly string[] | null,
  agent: string
): NativeChatTurnActivity | null {
  const t = useTranslate()
  return useMemo(
    () =>
      mcpServers
        ? {
            kind: 'description',
            text: t(
              'components.native-chat.status.startingWithMcpServers',
              'Starting {{agent}} with MCP servers: {{servers}}…',
              { agent, servers: mcpServers.join(', ') }
            )
          }
        : null,
    [agent, mcpServers, t]
  )
}
