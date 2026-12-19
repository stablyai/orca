import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AgentSessionMcpServer } from '../../../../../shared/agent-session/options/protocol/agent-session-mcp'
import type { AgentSessionMcpPanelState } from '../../../../../shared/agent-session/view/use-agent-session-mcp-panel'
import {
  groupAgentSessionMcpServers,
  ORCA_MCP_SOURCE
} from '../../../../../shared/agent-session/view/agent-session-mcp-server-presentation'
import { isTrayAtRest, mcpSourceLabel } from './native-chat-mcp-server-text'
import { NativeChatMcpServerRow, type McpServerAction } from './NativeChatMcpServerRow'
import {
  NativeChatMcpArtifactsNotice,
  showClaudeArtifactsNotice
} from './NativeChatMcpArtifactsNotice'

type Props = {
  state: AgentSessionMcpPanelState
  agentLabel: string
  runtime: 'local' | 'remote'
  hostName?: string
  signInWithOrca?: (server: AgentSessionMcpServer) => void
  run: (operation: McpServerAction) => void
  dismissSignIn: () => void
  openUrl: (url: string) => void
  openClaudeArtifactSetting?: () => void
}

export function NativeChatMcpTrayList({
  state,
  agentLabel,
  runtime,
  hostName,
  signInWithOrca,
  run,
  dismissSignIn,
  openUrl,
  openClaudeArtifactSetting
}: Props): React.JSX.Element {
  const t = useTranslate()
  const atRest = isTrayAtRest(state)
  const groups = groupAgentSessionMcpServers(state.servers)
  const showArtifacts = showClaudeArtifactsNotice(state)
  // Orca's group sits above the agent's own, so the list grows to keep them in view.
  const tall = groups.some((group) => group.source === ORCA_MCP_SOURCE)
  return (
    <div
      className={cn(
        'scrollbar-sleek overflow-y-auto border-t border-border py-1',
        tall ? 'max-h-80' : showArtifacts ? 'max-h-64' : 'max-h-52'
      )}
    >
      {showArtifacts ? (
        <ul
          role="list"
          aria-label={t('components.native-chat.mcp.claudeArtifacts', 'Claude Artifacts')}
        >
          <NativeChatMcpArtifactsNotice openSettings={openClaudeArtifactSetting} />
        </ul>
      ) : null}
      {groups.map((group) => {
        // Servers the agent reports no source for are its own; under Orca's, say whose.
        const label =
          group.source !== null ? mcpSourceLabel(group.source, t) : tall ? agentLabel : undefined
        return (
          <div key={group.source ?? ''}>
            {label ? (
              <p className="px-3 pt-1.5 pb-0.5 font-mono text-3xs uppercase tracking-wider text-muted-foreground">
                {label}
              </p>
            ) : null}
            <ul role="list" aria-label={label}>
              {group.servers.map((server) => (
                <NativeChatMcpServerRow
                  key={server.name}
                  server={server}
                  runtime={runtime}
                  hostName={hostName}
                  {...(signInWithOrca && server.orca?.signsIn && server.orca.url !== null
                    ? { signInWithOrca: () => signInWithOrca(server) }
                    : {})}
                  signIn={state.signIn?.server === server.name ? state.signIn : null}
                  pending={state.pending?.server === server.name ? state.pending : null}
                  busy={state.pending !== null}
                  failure={state.failure}
                  run={run}
                  dismissSignIn={dismissSignIn}
                  openUrl={openUrl}
                  atRest={atRest}
                />
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}
