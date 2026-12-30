import { useContext } from 'react'
import { AlertCircle, Wrench } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  mcpServersBroken,
  type McpServerCounts
} from '#shared/native-chat/transcript/notices/mcp-servers-notice'
import { mcpCountParts } from '../../mcp/native-chat-mcp-server-text'
import { NativeChatMcpTrayOpenContext } from '../../mcp/native-chat-mcp-tray-open-context'
import { NativeChatEventRow } from '../events/NativeChatEventRow'

/** The chat's MCP servers that need the person, in the `/mcp` list's own words. */
export function NativeChatMcpServersRow({
  counts,
  timestamp
}: {
  counts: McpServerCounts
  timestamp?: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const openList = useContext(NativeChatMcpTrayOpenContext)
  const broken = mcpServersBroken(counts)
  const parts = mcpCountParts(broken ? { ...counts, connected: 0 } : counts, t)
  const words = [
    t('components.native-chat.mcp.title', 'MCP servers'),
    ...(parts.length > 0
      ? parts.map((part) => part.text)
      : [t('components.native-chat.mcp.summary.connected', '{{count}} connected', { count: 0 })])
  ].join(' · ')
  const Icon = broken ? AlertCircle : Wrench
  return (
    <NativeChatEventRow
      icon={
        <Icon
          aria-hidden
          className={broken ? 'size-3.5 text-status-warning-foreground' : 'size-3.5'}
        />
      }
      timestamp={timestamp}
    >
      <span className="min-w-0 truncate" title={words}>
        {words}
      </span>
      {broken && openList ? (
        <button
          type="button"
          className="ml-1 shrink-0 rounded-sm text-xs font-medium text-chat-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={openList}
        >
          {t('components.native-chat.subagents.show', 'Show')}
        </button>
      ) : null}
    </NativeChatEventRow>
  )
}
