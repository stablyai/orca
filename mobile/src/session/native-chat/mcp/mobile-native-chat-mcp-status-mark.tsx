import type { AgentSessionMcpServer } from '../../../../../src/shared/agent-session/options/protocol/agent-session-mcp'
import { cn, View } from '../../../ui/primitives'

const DOT_CLASS = 'size-2 rounded-full'

/** A `/mcp` tray row's status dot. */
export function McpStatusMark({ status }: { status: AgentSessionMcpServer['status'] }) {
  switch (status) {
    case 'connected':
      return <View className={cn(DOT_CLASS, 'bg-success')} />
    case 'needs-auth':
      return <View className={cn(DOT_CLASS, 'bg-warning')} />
    case 'failed':
      return <View className={cn(DOT_CLASS, 'bg-danger')} />
    case 'disabled':
    case 'not-started':
    case 'unreported':
      return <View className={cn(DOT_CLASS, 'bg-faint-foreground')} />
    case 'pending':
      // An open ring, as on desktop: the server is still connecting.
      return (
        <View className="size-2.5 rounded-full border-2 border-muted-foreground border-t-transparent" />
      )
  }
}
