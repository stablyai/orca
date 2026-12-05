import { useShownCheckBasis } from '../../../mcp-servers/mcp-check-basis'
import { subscribeSharedClientEvents } from '../../../transport/connection/shared-client-events'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useWindowDimensions } from 'react-native'
import type { AgentSessionMcpServer } from '../../../../../src/shared/agent-session/options/protocol/agent-session-mcp'
import type { BotToolProblem } from '../../../../../src/shared/bot-tools'
import { createAgentSessionMcpPanelHook } from '../../../../../src/shared/agent-session/view/use-agent-session-mcp-panel'
import {
  newMcpProblemsRequestId,
  ORCA_MCP_SOURCE,
  uncheckedOrcaMcpServerIds,
  withOrcaMcpProblems
} from '../../../../../src/shared/agent-session/view/agent-session-mcp-server-presentation'
import {
  MobileMcpSignInSheet,
  type McpSignInTarget
} from '../../../mcp-servers/MobileMcpSignInSheet'
import {
  mcpServerProblemsCancel,
  mcpServerProblemsRead
} from '../../../mcp-servers/mcp-server-operations'
import { useMcpHostName } from '../../../mcp-servers/use-mcp-host-name'
import { openExternalLink } from '../../../platform/external-links/external-link'
import { WorkspaceServerContext } from '../../../worktree/execution-hosts/workspace-server-context'
import { useMobileNativeChatLowerGeometry } from '../lower-region/mobile-native-chat-lower-region-context'
import type { MobileStructuredMcpPanel } from './use-mobile-structured-mcp-panel'
import { MobileNativeChatMcpPanel } from './MobileNativeChatMcpPanel'

const useAgentSessionMcpPanel = createAgentSessionMcpPanelHook({
  useCallback,
  useEffect,
  useRef,
  useState
})

// Of the chat's visible height, which shrinks while the keyboard is up; Orca's group above the
// agent's own gets more of it.
const LIST_SHARE = 0.4
const LIST_SHARE_WITH_ORCA = 0.5
// The host's check starts every server in its list; Settings waits as long.
const PROBLEMS_TIMEOUT_MS = 120_000
const NO_PROBLEMS: Readonly<Record<string, BotToolProblem>> = {}

/** The `/mcp` tray on the composer's top edge; each opening reads the servers afresh. */
export function MobileNativeChatMcpTray({
  panel
}: {
  panel: MobileStructuredMcpPanel | null | undefined
}): React.JSX.Element | null {
  return panel?.open ? <McpTrayContent panel={panel} /> : null
}

/**
 * The problems of an at-rest chat's Orca servers (`ids`, a comma-joined key; none when empty) by
 * server id, from the check its MCP servers page runs over just those; one run per tray opening,
 * ended when the tray closes or the agent starts.
 */
function useOrcaMcpProblems(
  orca: MobileStructuredMcpPanel['orca'],
  ids: string,
  refreshKey: string
): Readonly<Record<string, BotToolProblem>> {
  const [loaded, setLoaded] = useState<{
    runKey: string
    problems: Readonly<Record<string, BotToolProblem>>
  }>({ runKey: '', problems: NO_PROBLEMS })
  const client = orca?.client
  const agent = orca?.agent
  const runKey = client && ids ? `${ids}\0${refreshKey}` : ''
  // A shown check under settings the host no longer runs is old, even with no notice of it.
  const { answered, stale } = useShownCheckBasis(orca?.hostId, client ?? null)
  useEffect(() => {
    if (!client || !ids || !runKey) {
      return undefined
    }
    let live = true
    const requestId = newMcpProblemsRequestId()
    // Only Claude Code and Codex run the check; the host picks Claude Code for the rest.
    const checker = agent === 'claude' || agent === 'codex' ? agent : undefined
    void mcpServerProblemsRead
      .request(
        client,
        { ...(checker ? { agent: checker } : {}), ids: ids.split(','), requestId },
        { timeoutMs: PROBLEMS_TIMEOUT_MS }
      )
      .then((reply) => {
        if (live) {
          const answer = mcpServerProblemsRead.interpret(reply)
          setLoaded({ runKey, problems: answer.problems })
          answered(answer.checkBasis)
        }
      })
      // A check that can't run leaves the rows as the host listed them.
      .catch(() => {})
    // The list or the agent's Arguments changed while the tray is open: the check no longer says
    // how the servers are now, so its rows go back to as the host lists them, a late answer too.
    // A reconnect's replayed ready stands for notices missed meanwhile, so it counts as one.
    const stopListening = subscribeSharedClientEvents(client, (event) => {
      const missedNotices = event.type === 'ready' && 'replayed' in event && event.replayed === true
      if ((event.type === 'mcpServersChanged' || missedNotices) && live) {
        live = false
        setLoaded({ runKey: '', problems: NO_PROBLEMS })
        void mcpServerProblemsCancel.request(client, { requestId }).catch(() => {})
      }
    })
    return () => {
      live = false
      stopListening()
      void mcpServerProblemsCancel.request(client, { requestId }).catch(() => {})
    }
  }, [agent, client, ids, runKey, answered])
  return stale ? NO_PROBLEMS : runKey && loaded.runKey === runKey ? loaded.problems : NO_PROBLEMS
}

function McpTrayContent({ panel }: { panel: MobileStructuredMcpPanel }) {
  // Only a host whose MCP servers are on (it has their page) says a reconnect is still failing.
  const state = useAgentSessionMcpPanel(panel.request, openExternalLink, panel.refreshKey, {
    reconnectFeedback: panel.manage !== null
  })
  const [recheck, setRecheck] = useState(0)
  // Before the agent starts, Orca checks its own servers and signs in to them itself.
  const problems = useOrcaMcpProblems(
    panel.orca,
    panel.orca ? uncheckedOrcaMcpServerIds(state.servers) : '',
    `${panel.refreshKey}:${recheck}`
  )
  const servers = useMemo(
    () => withOrcaMcpProblems(state.servers, problems, panel.orca?.agent ?? ''),
    [panel.orca?.agent, state.servers, problems]
  )
  const [signingIn, setSigningIn] = useState<McpSignInTarget | null>(null)
  // On a remote workspace server, name that server in the sign-in sheet instead of the paired desktop.
  const workspaceServer = useContext(WorkspaceServerContext)
  const serverName = workspaceServer?.name?.trim() ?? ''
  const pairedHostName = useMcpHostName(signingIn && !serverName ? (panel.orca?.hostId ?? '') : '')
  const hostName = serverName || pairedHostName
  const readAgain = state.retry
  const signInWithOrca = useCallback((server: AgentSessionMcpServer) => {
    if (server.orca?.url) {
      setSigningIn({ id: server.orca.id, name: server.name, detail: server.orca.url })
    }
  }, [])
  const window = useWindowDimensions()
  const { allocationHeight } = useMobileNativeChatLowerGeometry()
  const visibleHeight = allocationHeight ? Math.min(window.height, allocationHeight) : window.height
  return (
    <>
      <MobileNativeChatMcpPanel
        {...state}
        servers={servers}
        {...(panel.orca ? { signInWithOrca } : {})}
        run={(operation) => void state.run(operation)}
        retry={() => void state.retry()}
        openUrl={openExternalLink}
        onClose={panel.close}
        onManage={panel.manage}
        agentLabel={panel.agentLabel}
        listMaxHeight={Math.round(
          visibleHeight *
            (servers.some((server) => server.source === ORCA_MCP_SOURCE)
              ? LIST_SHARE_WITH_ORCA
              : LIST_SHARE)
        )}
      />
      <MobileMcpSignInSheet
        client={panel.orca?.client ?? null}
        server={signingIn}
        hostName={hostName}
        online={panel.orca?.online ?? false}
        onClose={() => setSigningIn(null)}
        onSignedIn={() => {
          setSigningIn(null)
          setRecheck((count) => count + 1)
          void readAgain()
        }}
      />
    </>
  )
}
