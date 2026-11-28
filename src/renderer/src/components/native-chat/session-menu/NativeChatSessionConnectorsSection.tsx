import { useTranslate } from '@/i18n/use-translate'
import { McpTrayList, McpTrayStatus } from '../mcp/NativeChatMcpTray'
import { useNativeChatMcpServers } from '../mcp/use-native-chat-mcp-servers'
import type { NativeChatSessionMenuSource } from './use-native-chat-session-menu-source'

function ConnectorsHeading({ children }: { children?: React.ReactNode }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="min-w-0 truncate text-sm" aria-live="polite">
      <span className="font-medium text-foreground">
        {t('components.native-chat.sessionMenu.connectors', 'Connectors')}
      </span>
      <span className="text-xs text-muted-foreground">{children}</span>
    </p>
  )
}

/** The chat's MCP servers with their status and per-session switches; the tray keeps sign-in. */
function ConnectorsList({
  source,
  mcpPanel,
  onDone
}: {
  source: NativeChatSessionMenuSource
  mcpPanel: NonNullable<NativeChatSessionMenuSource['mcpPanel']>
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { view } = useNativeChatMcpServers({
    sessionId: source.sessionId,
    target: source.target,
    agent: mcpPanel.agent,
    agentLabel: mcpPanel.agentLabel,
    opens: 0
  })
  // Orca's own sign-in opens a dialog this popover would close over; the tray offers it.
  const { signInWithOrca: _signInWithOrca, ...rowView } = view
  const listed = view.state.result !== null && view.state.servers.length > 0
  return (
    <>
      <ConnectorsHeading>
        <McpTrayStatus {...rowView} onClose={onDone} />
      </ConnectorsHeading>
      {listed ? (
        <div className="-mx-3 mt-1.5 text-xs">
          <McpTrayList {...rowView} onClose={onDone} />
        </div>
      ) : null}
      <button
        type="button"
        className="mt-1.5 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          mcpPanel.open()
          onDone()
        }}
      >
        {t('components.native-chat.sessionMenu.openMcpTray', 'Sign in and more in /mcp')}
      </button>
    </>
  )
}

export function NativeChatSessionConnectorsSection({
  source,
  onDone
}: {
  source: NativeChatSessionMenuSource
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const mcpPanel = source.mcpPanel
  return (
    <section data-native-chat-session-connectors="" className="px-3 py-2.5">
      {mcpPanel && !source.sessionPending ? (
        <ConnectorsList source={source} mcpPanel={mcpPanel} onDone={onDone} />
      ) : (
        <>
          <ConnectorsHeading />
          <p className="mt-1 text-xs text-muted-foreground">
            {source.sessionPending
              ? t(
                  'components.native-chat.sessionMenu.connectorsPending',
                  'Available once the chat has started.'
                )
              : t(
                  'components.native-chat.sessionMenu.connectorsUnsupported',
                  'This agent’s host doesn’t list its connectors here.'
                )}
          </p>
        </>
      )}
    </section>
  )
}
