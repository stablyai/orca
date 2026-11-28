import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult,
  AgentSessionMcpServer
} from '../../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { createAgentSessionMcpPanelHook } from '../../../../../shared/agent-session/view/use-agent-session-mcp-panel'
import {
  uncheckedOrcaMcpServerIds,
  withOrcaMcpProblems
} from '../../../../../shared/agent-session/view/agent-session-mcp-server-presentation'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '../../../../../shared/mcp-servers/mcp-servers'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { openMcpServersSettings } from '@/components/settings/navigation/open-mcp-servers-settings'
import {
  McpServerSignInDialog,
  type McpSignInServer
} from '@/components/settings/mcp-servers/McpServerSignInDialog'
import { useSettingsHostLabel } from '@/components/settings/host-scope/use-host-setting'
import { useStructuredAgentSessionHostExecutionPhase } from '../session/status/structured-agent-session-status-hooks'
import type { McpTrayViewProps } from './NativeChatMcpTray'
import { useOrcaMcpProblems } from './use-orca-mcp-problems'

const useAgentSessionMcpPanel = createAgentSessionMcpPanelHook({
  useCallback,
  useEffect,
  useRef,
  useState
})

// Sign-in belongs in the user's browser, where their accounts are.
const openSignInPage = (url: string): void => {
  openAppHttpLink(url, { destination: 'system' })
}

export type NativeChatMcpServersArgs = {
  sessionId: string
  target: RuntimeClientTarget
  agent: string
  agentLabel: string
  /** A new value re-reads the servers. */
  opens: number
}

/** One read of a chat's MCP servers and the actions on them, for `/mcp`'s tray and the session menu. */
export function useNativeChatMcpServers({
  sessionId,
  target,
  agent,
  agentLabel,
  opens
}: NativeChatMcpServersArgs): {
  view: Omit<McpTrayViewProps, 'onClose'>
  signInDialog: React.JSX.Element
} {
  const call = useCallback(
    (operation: AgentSessionMcpOperation) =>
      callStructuredAgentSession<AgentSessionMcpResult>(target, 'agentSession.mcp', {
        sessionId,
        operation
      }),
    [sessionId, target]
  )
  // An agent at rest has no servers to list; re-read once it starts or stops.
  const phase = useStructuredAgentSessionHostExecutionPhase(sessionId, target)
  // Only a host whose MCP servers are on has a settings page for them.
  const managed = useStructuredAgentSessionHostCapability(target, MCP_SERVERS_RUNTIME_CAPABILITY)
  const panel = useAgentSessionMcpPanel(call, openSignInPage, `${opens}:${phase}`, {
    reconnectFeedback: managed
  })
  const readAgain = panel.retry
  const [retrying, setRetrying] = useState(false)
  const retry = useCallback(() => {
    setRetrying(true)
    void readAgain().finally(() => setRetrying(false))
  }, [readAgain])
  // Before the agent starts, Orca checks its own servers and signs in to them itself.
  const problems = useOrcaMcpProblems(
    target,
    agent,
    managed ? uncheckedOrcaMcpServerIds(panel.servers) : ''
  )
  const servers = useMemo(
    () => withOrcaMcpProblems(panel.servers, problems, agent),
    [agent, panel.servers, problems]
  )
  const hostName = useSettingsHostLabel(target)
  const [signingIn, setSigningIn] = useState<McpSignInServer | null>(null)
  const signInWithOrca = useCallback((server: AgentSessionMcpServer) => {
    if (server.orca?.url) {
      setSigningIn({ id: server.orca.id, name: server.name, detail: server.orca.url })
    }
  }, [])
  return {
    view: {
      state: servers === panel.servers ? panel : { ...panel, servers },
      hostName,
      signInWithOrca,
      agentLabel,
      runtime: target.kind === 'local' ? 'local' : 'remote',
      run: (operation) => void panel.run(operation),
      retry,
      retrying,
      dismissSignIn: panel.dismissSignIn,
      openUrl: openSignInPage,
      ...(managed ? { manageServers: () => openMcpServersSettings(target) } : {})
    },
    signInDialog: (
      <McpServerSignInDialog
        target={target}
        hostName={hostName}
        server={signingIn}
        onClose={() => {
          setSigningIn(null)
          void readAgain()
        }}
      />
    )
  }
}
