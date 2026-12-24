import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { ArrowUpRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { onMcpServersChanged } from '@/lib/mcp-servers-changed-window-event'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult,
  AgentSessionMcpServer
} from '../../../../../shared/agent-session/options/protocol/agent-session-mcp'
import type { AgentSessionMcpPanelState } from '../../../../../shared/agent-session/view/use-agent-session-mcp-panel'
import {
  uncheckedOrcaMcpServerIds,
  withOrcaMcpProblems
} from '../../../../../shared/agent-session/view/agent-session-mcp-server-presentation'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '../../../../../shared/mcp-servers/mcp-servers'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { openMcpServersSettings } from '@/components/settings/navigation/open-mcp-servers-settings'
import { openClaudeArtifactSetting } from '@/components/settings/navigation/open-claude-artifact-setting'
import {
  McpServerSignInDialog,
  type McpSignInServer
} from '@/components/settings/mcp-servers/McpServerSignInDialog'
import { useStableMcpTarget } from '@/components/settings/mcp-servers/use-mcp-servers'
import { useSettingsHostLabel } from '@/components/settings/host-scope/use-host-setting'
import { NativeChatComposerTabStrip } from '../composer/controls/NativeChatComposerTabStrip'
import { useStructuredAgentSessionHostExecutionPhase } from '../session/status/structured-agent-session-status-hooks'
import { isTrayAtRest, mcpTraySummary } from './native-chat-mcp-server-text'
import {
  NativeChatMcpTrayFailure,
  McpTrayFailureStatus,
  McpTrayLiveStatus
} from './NativeChatMcpTrayFailure'
import { PendingLabel, type McpServerAction } from './NativeChatMcpServerRow'
import { useDeferredPending } from './use-deferred-pending'
import { useOrcaMcpProblems } from './use-orca-mcp-problems'
import { useDesktopAgentSessionMcpPanel } from './use-remote-agent-mcp-loopback'
import { openMcpSignInPage } from './native-chat-mcp-sign-in-page'
import { showClaudeArtifactsNotice } from './NativeChatMcpArtifactsNotice'
import { NativeChatMcpTrayList } from './NativeChatMcpTrayList'

/** `/mcp`'s tray on the composer's top edge; each opening mounts a fresh read of the chat's servers. */
export function NativeChatMcpTray({
  sessionId,
  target,
  agent,
  agentLabel,
  opens,
  onClose
}: {
  sessionId: string
  target: RuntimeClientTarget
  agent: string
  agentLabel: string
  opens: number
  onClose: () => void
}): React.JSX.Element {
  const host = useStableMcpTarget(target)
  const hostId = getRuntimeTargetHostId(host)
  const call = useCallback(
    (operation: AgentSessionMcpOperation) =>
      callStructuredAgentSession<AgentSessionMcpResult>(host, 'agentSession.mcp', {
        sessionId,
        operation
      }),
    [sessionId, host]
  )
  const phase = useStructuredAgentSessionHostExecutionPhase(sessionId, host)
  const managed = useStructuredAgentSessionHostCapability(host, MCP_SERVERS_RUNTIME_CAPABILITY)
  const [listChanges, setListChanges] = useState(0)
  useEffect(() => {
    if (!managed) {
      return
    }
    return onMcpServersChanged(() => {
      setListChanges((count) => count + 1)
    }, hostId)
  }, [hostId, managed])
  const panel = useDesktopAgentSessionMcpPanel({
    host,
    call,
    refreshKey: `${opens}:${phase}:${listChanges}`,
    reconnectFeedback: managed,
    openBrowser: openMcpSignInPage
  })
  const readAgain = panel.retry
  const [retrying, setRetrying] = useState(false)
  const [retries, setRetries] = useState(0)
  const retry = (): void => {
    setRetrying(true)
    setRetries((count) => count + 1)
    void readAgain().finally(() => setRetrying(false))
  }
  // Before the agent starts, Orca checks its own servers and signs in to them itself.
  const { problems, checking } = useOrcaMcpProblems(
    host,
    agent,
    managed ? uncheckedOrcaMcpServerIds(panel.servers) : '',
    `${opens}:${retries}:${listChanges}`
  )
  const servers = useMemo(
    () => withOrcaMcpProblems(panel.servers, problems, agent),
    [agent, panel.servers, problems]
  )
  const hostName = useSettingsHostLabel(host)
  const [signingIn, setSigningIn] = useState<McpSignInServer | null>(null)
  const signInWithOrca = useCallback((server: AgentSessionMcpServer) => {
    if (server.orca?.url) {
      setSigningIn({ id: server.orca.id, name: server.name, detail: server.orca.url })
    }
  }, [])
  return (
    <>
      <NativeChatMcpTrayView
        state={servers === panel.servers ? panel : { ...panel, servers }}
        hostName={hostName}
        signInWithOrca={signInWithOrca}
        agentLabel={agentLabel}
        runtime={panel.runtime}
        run={(operation) => void panel.run(operation)}
        retry={retry}
        retrying={retrying}
        checking={checking}
        dismissSignIn={panel.dismissSignIn}
        openUrl={openMcpSignInPage}
        onClose={onClose}
        {...(managed ? { manageServers: () => openMcpServersSettings(host) } : {})}
        openClaudeArtifactSetting={() => openClaudeArtifactSetting(host)}
      />
      <McpServerSignInDialog
        target={host}
        hostName={hostName}
        server={signingIn}
        onClose={() => {
          setSigningIn(null)
          void readAgain()
        }}
      />
    </>
  )
}

type McpTrayViewProps = {
  state: AgentSessionMcpPanelState
  agentLabel: string
  runtime: 'local' | 'remote'
  /** The chat's host, as a command that won't start names it. */
  hostName?: string
  /** Opens Orca's own sign-in to a server it signs in to itself. */
  signInWithOrca?: (server: AgentSessionMcpServer) => void
  run: (operation: McpServerAction) => void
  retry: () => void
  retrying: boolean
  /** At-rest pre-send problems check is running. */
  checking?: boolean
  dismissSignIn: () => void
  openUrl: (url: string) => void
  onClose: () => void
  /** Opens the host's MCP servers settings; absent on a host without them. */
  manageServers?: () => void
  openClaudeArtifactSetting?: () => void
}

export function NativeChatMcpTrayView(props: McpTrayViewProps): React.JSX.Element {
  const t = useTranslate()
  const title = t('components.native-chat.mcp.title', 'MCP servers')
  const [openFailure, setOpenFailure] = useState<AgentSessionMcpPanelState['result']>(null)
  const failureOpen = openFailure !== null && openFailure === props.state.result
  const failureId = useId()
  const failureMessage = props.state.result?.status === 'failed' ? props.state.result.message : null
  const hasDetails = Boolean(failureMessage?.trim())
  // An agent at rest lists what its next start gets under the line saying it isn't running.
  const listed = props.state.result !== null && props.state.servers.length > 0
  return (
    <NativeChatComposerTabStrip layout="stack" data-native-chat-mcp-tray="">
      <section
        aria-label={title}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) {
            return
          }
          event.preventDefault()
          event.stopPropagation()
          props.onClose()
        }}
      >
        <div
          className={cn(
            'flex min-h-8 gap-2 pr-1 pl-3',
            props.state.result?.status === 'failed' ? 'items-start py-1' : 'items-center'
          )}
        >
          <div
            className={cn(
              'min-w-0 flex-1 break-words',
              props.state.result?.status !== 'failed' && 'truncate'
            )}
          >
            <span className="font-medium text-foreground">{title}</span>
            {props.state.result?.status === 'failed' ? (
              <span className="text-muted-foreground">{SEPARATOR}</span>
            ) : null}
            <McpTrayLiveStatus
              failed={props.state.result?.status === 'failed'}
              hasDetails={hasDetails}
              title={title}
            >
              {props.state.result?.status !== 'failed' ? <McpTrayStatus {...props} /> : null}
            </McpTrayLiveStatus>
            {props.state.result?.status === 'failed' && hasDetails ? (
              <McpTrayFailureStatus
                hasDetails={hasDetails}
                open={failureOpen}
                detailsId={failureId}
                onToggle={() => setOpenFailure(failureOpen ? null : props.state.result)}
              />
            ) : null}
            {props.state.result?.status === 'failed' ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="align-middle"
                disabled={props.retrying}
                onClick={() => {
                  setOpenFailure(null)
                  props.retry()
                }}
              >
                <PendingLabel pending={props.retrying}>
                  {t('components.native-chat.mcp.retry', 'Retry')}
                </PendingLabel>
              </Button>
            ) : null}
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="shrink-0"
                aria-label={t('components.native-chat.mcp.close', 'Close')}
                onClick={props.onClose}
              >
                <X className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('components.native-chat.mcp.close', 'Close')}
            </TooltipContent>
          </Tooltip>
        </div>
        {props.state.result?.status === 'failed' && hasDetails ? (
          <div id={failureId} hidden={!failureOpen}>
            {failureOpen ? <NativeChatMcpTrayFailure message={failureMessage!} /> : null}
          </div>
        ) : null}
        {listed && props.state.servers.some((server) => server.status === 'unreported') ? (
          <p className="border-t border-border px-3 py-1.5 text-muted-foreground">
            {t(
              'components.native-chat.mcp.unreported',
              '{{agent}} doesn’t report connection status',
              { agent: props.agentLabel }
            )}
          </p>
        ) : null}
        {listed || showClaudeArtifactsNotice(props.state) ? (
          <NativeChatMcpTrayList {...props} />
        ) : null}
        {props.manageServers ? (
          <div className="flex h-8 items-center border-t border-border px-3">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={props.manageServers}
            >
              {t('components.native-chat.mcp.manage', 'Manage MCP servers')}
              <ArrowUpRight className="size-3" aria-hidden />
            </button>
          </div>
        ) : null}
      </section>
    </NativeChatComposerTabStrip>
  )
}

const SEPARATOR = ' · '

/** The header's words after the title: the counts, or the one line a panel-level state needs. */
function McpTrayStatus({ state, checking }: McpTrayViewProps): React.JSX.Element | null {
  const t = useTranslate()
  const loading = useDeferredPending(state.result === null)
  const probing = useDeferredPending(checking === true && state.result?.status !== 'failed')
  if (state.result === null) {
    return loading ? (
      <span aria-busy="true">
        {SEPARATOR}
        <LoadingSpinner className="mr-1 inline-block size-3 align-[-0.125em]" />
        {t('components.native-chat.mcp.loading', 'Loading…')}
      </span>
    ) : null
  }
  const checkingBadge = probing ? (
    <span className="text-muted-foreground" aria-busy="true">
      {SEPARATOR}
      <LoadingSpinner className="mr-1 inline-block size-3 align-[-0.125em]" />
      {t('components.native-chat.mcp.checking', 'Checking…')}
    </span>
  ) : null
  const line = isTrayAtRest(state)
    ? t('components.native-chat.mcp.notRunning', 'Connect when you send your next message')
    : state.result.status === 'unsupported'
      ? t('components.native-chat.mcp.notAvailable', 'Not available for this chat')
      : state.servers.length === 0
        ? t('components.native-chat.mcp.empty', 'None set up for this chat')
        : null
  if (line !== null) {
    return (
      <>
        <span title={line}>
          {SEPARATOR}
          {line}
        </span>
        {checkingBadge}
      </>
    )
  }
  return (
    <>
      {mcpTraySummary(state.servers, state.signIn, t).map((part) => (
        <span key={part.text} className={cn(part.tone === 'warning' && 'text-chat-warning')}>
          <span className="text-muted-foreground">{SEPARATOR}</span>
          {part.text}
        </span>
      ))}
      {checkingBadge}
    </>
  )
}
