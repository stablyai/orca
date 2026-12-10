import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { ensureBotHomeChat } from '../../bots/host-bots-read'
import { serverUpdateNeededNotice } from '../../host-route-notice'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { workspaceRouteExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { ServerWorkspaces } from '../../worktree/execution-hosts/server-workspaces'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

export type SidebarBotHomeRow = Pick<Worktree, 'worktreeId' | 'hostId' | 'displayName' | 'repo'>

export type OpenSidebarBotHomeDeps = {
  connected: boolean
  clientForRow: (item: Pick<Worktree, 'hostId'>) => RpcClient | null
  openWorktreeSession: (item: SidebarBotHomeRow, paneKey?: string) => void
  ensureHomeChat?: typeof ensureBotHomeChat
  isCurrent?: () => boolean
}

/** Ensures the bot's Home Chat on its owning host before opening the workspace, matching Home's bot open. */
export async function openSidebarBotHome(
  item: SidebarBotHomeRow,
  botId: string,
  fallbackChatSessionId: string | null | undefined,
  deps: OpenSidebarBotHomeDeps
): Promise<void> {
  const { connected, clientForRow, openWorktreeSession, isCurrent } = deps
  const ensureHomeChat = deps.ensureHomeChat ?? ensureBotHomeChat
  const rowClient = connected ? clientForRow(item) : null
  let sessionId = fallbackChatSessionId ?? null
  if (rowClient) {
    const opened = await ensureHomeChat(rowClient, botId)
    if (isCurrent?.() === false) {
      return
    }
    sessionId = opened.sessionId ?? sessionId
  }
  openWorktreeSession(item, sessionId ? chatPaneKey(sessionId) : undefined)
}

export function useSidebarBotHomeOpen(args: {
  client: RpcClient | null
  clientForRow: (item: Pick<Worktree, 'hostId'>) => RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
  openWorktreeSession: (item: SidebarBotHomeRow, paneKey?: string) => void
  state: { serverWorkspaces: ServerWorkspaces; setServerNotice: (notice: string | null) => void }
  /** Shared with other navigation so a home-chat reply cannot reopen over a later route. */
  epochRef?: MutableRefObject<number>
}) {
  const {
    client,
    clientForRow,
    connState,
    hostCapabilities,
    openWorktreeSession,
    state: { serverWorkspaces, setServerNotice }
  } = args
  const localEpoch = useRef(0)
  const openSeqRef = args.epochRef ?? localEpoch
  useEffect(
    () => () => {
      openSeqRef.current += 1
    },
    []
  )
  const openWorktree = useCallback(
    (item: SidebarBotHomeRow, paneKey?: string) => {
      openSeqRef.current += 1
      openWorktreeSession(item, paneKey)
    },
    [openWorktreeSession]
  )
  const openBotHomeSession = useCallback(
    (item: SidebarBotHomeRow, botId: string, fallbackChatSessionId?: string | null) => {
      const server = serverWorkspaces.hosts.find((host) => host.hostId === item.hostId)
      if (server?.relay === 'update-needed') {
        setServerNotice(serverUpdateNeededNotice(server.label))
        return
      }
      if (workspaceRouteExecutionHost(client, hostCapabilities, item.hostId) === null) {
        return
      }
      const seq = (openSeqRef.current += 1)
      void openSidebarBotHome(item, botId, fallbackChatSessionId, {
        connected: connState === 'connected',
        clientForRow,
        openWorktreeSession,
        isCurrent: () => openSeqRef.current === seq
      })
    },
    [
      client,
      clientForRow,
      connState,
      hostCapabilities,
      openWorktreeSession,
      serverWorkspaces,
      setServerNotice
    ]
  )
  return { openBotHomeSession, openWorktreeSession: openWorktree }
}
