import { useState, type ReactNode } from 'react'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpServer,
  AgentSessionMcpSignIn
} from '../../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { hostCopyMessageText } from '@/lib/host-copy/host-copy-text'
import {
  McpServerSearch,
  matchesMcpServer
} from '@/components/settings/mcp-servers/McpServerSearch'
import { isTrayAtRest, mcpSourceLabel, mcpServerStatusLine } from './native-chat-mcp-server-text'
import {
  groupAgentSessionMcpServers,
  ORCA_MCP_SOURCE,
  agentSessionMcpRowFailure,
  agentSessionMcpServerDisplayName,
  agentSessionMcpShownStatus
} from '../../../../../shared/agent-session/view/agent-session-mcp-server-presentation'
import type {
  AgentSessionMcpFailure,
  AgentSessionMcpPanelState
} from '../../../../../shared/agent-session/view/use-agent-session-mcp-panel'
import { useDeferredPending } from './use-deferred-pending'

type McpServerAction = Exclude<AgentSessionMcpOperation, { action: 'status' }>

const DOT_CLASS: Record<Exclude<AgentSessionMcpServer['status'], 'pending'>, string> & {
  pending?: undefined
} = {
  connected: 'bg-status-success',
  'needs-auth': 'bg-status-warning',
  failed: 'bg-destructive',
  disabled: 'bg-muted-foreground/40',
  'not-started': 'bg-muted-foreground/40',
  unreported: 'bg-muted-foreground/40'
}

/** The label keeps its width while a spinner stands in for it. */
export function PendingLabel({ pending, children }: { pending: boolean; children: ReactNode }) {
  const spinning = useDeferredPending(pending)
  return (
    <span className="relative inline-flex items-center justify-center">
      <span className={cn(spinning && 'invisible')}>{children}</span>
      {spinning ? <LoadingSpinner className="absolute size-3" /> : null}
    </span>
  )
}

/** Indents a row's detail under its name, past the status dot. */
const DETAIL_INSET = 'mr-2 mb-1.5 ml-8'

function NativeChatMcpServerRow({
  server,
  hidden,
  runtime,
  hostName,
  signInWithOrca,
  signIn,
  pending,
  busy,
  failure,
  run,
  dismissSignIn,
  openUrl,
  atRest = false
}: {
  server: AgentSessionMcpServer
  hidden: boolean
  /** Where the agent runs: only an agent on this computer receives the browser's sign-in callback. */
  runtime: 'local' | 'remote'
  hostName?: string
  /** Orca signs in to this server itself, in its own sign-in dialog. */
  signInWithOrca?: () => void
  /** This row's sign-in in progress. */
  signIn: AgentSessionMcpSignIn | null
  /** This row's action in flight. */
  pending: McpServerAction | null
  /** Any row's action is in flight; the panel runs one at a time. */
  busy: boolean
  /** The panel's last refused action; a null message has no detail. */
  failure: AgentSessionMcpFailure | null
  run: (operation: McpServerAction) => void
  dismissSignIn: () => void
  openUrl: (url: string) => void
  /** The tray already says servers connect on the next message, so rows waiting for it say nothing. */
  atRest?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const name = server.name
  const refusal = agentSessionMcpRowFailure(server, failure, signIn)
  const enabled = pending?.action === 'toggle' ? pending.enabled : server.status !== 'disabled'
  const statusLine = signIn
    ? signIn.finish === 'external'
      ? t('components.native-chat.mcp.signIn.external', 'Finish on the page that opened')
      : runtime === 'local'
        ? t('components.native-chat.mcp.signIn.waitingBrowser', 'Waiting for your browser…')
        : t('components.native-chat.mcp.signIn.waiting', 'Waiting for sign-in…')
    : atRest && server.status === 'not-started'
      ? ''
      : mcpServerStatusLine(server, t, hostName)
  const cancel = (
    <Button type="button" variant="ghost" size="xs" onClick={dismissSignIn}>
      {t('components.native-chat.mcp.cancel', 'Cancel')}
    </Button>
  )
  const actions = signIn ? (
    <>
      {signIn.finish === 'external' ? (
        // The provider's site finishes it; reconnecting picks the new sign-in up.
        <Button
          type="button"
          size="xs"
          disabled={busy}
          onClick={() => run({ action: 'reconnect', server: signIn.server })}
        >
          <PendingLabel pending={pending?.action === 'reconnect'}>
            {t('components.native-chat.mcp.signIn.done', 'Done')}
          </PendingLabel>
        </Button>
      ) : (
        <Button type="button" variant="ghost" size="xs" onClick={() => openUrl(signIn.url)}>
          {t('components.native-chat.mcp.signIn.openAgain', 'Open again')}
        </Button>
      )}
      {cancel}
    </>
  ) : (server.canSignIn || signInWithOrca) &&
    agentSessionMcpShownStatus(server) === 'needs-auth' ? (
    <Button
      type="button"
      size="xs"
      disabled={busy}
      onClick={signInWithOrca ?? (() => run({ action: 'signIn', server: name }))}
    >
      <PendingLabel pending={pending?.action === 'signIn'}>
        {t('components.native-chat.mcp.signIn.action', 'Sign in')}
      </PendingLabel>
    </Button>
  ) : server.canReconnect &&
    server.orcaChange !== 'changed' &&
    agentSessionMcpShownStatus(server) === 'failed' ? (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={busy}
      onClick={() => run({ action: 'reconnect', server: name })}
    >
      <PendingLabel pending={pending?.action === 'reconnect'}>
        {t('components.native-chat.mcp.reconnect', 'Reconnect')}
      </PendingLabel>
    </Button>
  ) : null
  return (
    <li hidden={hidden}>
      <div className="flex h-8 min-w-0 items-center gap-2 pr-2 pl-3">
        <span aria-hidden="true" className="flex size-3 shrink-0 items-center justify-center">
          {signIn || agentSessionMcpShownStatus(server) === 'pending' ? (
            <LoadingSpinner className="size-3 text-muted-foreground" />
          ) : (
            <span
              className={cn(
                'size-1.75 rounded-full',
                DOT_CLASS[agentSessionMcpShownStatus(server)]
              )}
            />
          )}
        </span>
        <span
          className="max-w-1/2 shrink-0 truncate font-medium text-foreground"
          title={server.name}
        >
          {agentSessionMcpServerDisplayName(server)}
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            agentSessionMcpShownStatus(server) === 'failed' && !signIn
              ? 'text-destructive'
              : 'text-muted-foreground'
          )}
          title={statusLine}
        >
          {statusLine}
        </span>
        {actions}
        {server.canToggle && !signIn && server.orcaChange !== 'removed' ? (
          <Switch
            size="compact"
            checked={enabled}
            disabled={busy}
            aria-label={t('components.native-chat.mcp.toggle', 'Use {{name}}', { name })}
            onCheckedChange={(checked) => run({ action: 'toggle', server: name, enabled: checked })}
          />
        ) : null}
      </div>
      {signIn?.finish === 'callback' && runtime === 'remote' ? (
        <McpSignInAddressBox
          key={signIn.url}
          signIn={signIn}
          pending={pending}
          busy={busy}
          run={run}
        />
      ) : null}
      {refusal ? (
        <p className={cn(DETAIL_INSET, '-mt-1 text-destructive')}>
          {refusal.kind === 'signInUnfinished'
            ? t(
                'components.native-chat.mcp.signIn.unfinished',
                'Sign-in isn’t finished yet. Finish it on the page that opened, then press Done.'
              )
            : refusal.kind === 'stillFailing'
              ? t('components.native-chat.mcp.stillFailing', 'Still failing after reconnecting.')
              : refusal.message === null
                ? t('components.native-chat.mcp.actionFailed', 'Couldn’t do that. Try again.')
                : hostCopyMessageText(refusal.message, t)}
        </p>
      ) : null}
    </li>
  )
}

/** A browser on another device can't reach the agent's callback; the user pastes where it landed. */
function McpSignInAddressBox({
  signIn,
  pending,
  busy,
  run
}: {
  signIn: AgentSessionMcpSignIn
  pending: McpServerAction | null
  busy: boolean
  run: (operation: McpServerAction) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [callbackUrl, setCallbackUrl] = useState('')
  const address = callbackUrl.trim()
  return (
    <form
      className={cn(DETAIL_INSET, 'rounded-md border border-border bg-background p-2')}
      onSubmit={(event) => {
        event.preventDefault()
        if (address && !busy) {
          run({ action: 'finishSignIn', server: signIn.server, callbackUrl: address })
        }
      }}
    >
      <p className="mb-1.5 text-muted-foreground">
        {t(
          'components.native-chat.mcp.signIn.remote',
          'After you sign in, the browser lands on a page that won’t load. Copy that page’s address and paste it here.'
        )}
      </p>
      <div className="flex items-center gap-1.5">
        <Input
          autoFocus
          variant="code"
          density="compact"
          className="h-6 min-w-0 flex-1"
          value={callbackUrl}
          onChange={(event) => setCallbackUrl(event.target.value)}
          placeholder={t(
            'components.native-chat.mcp.signIn.pastePlaceholder',
            'http://localhost:…'
          )}
          aria-label={t('components.native-chat.mcp.signIn.addressLabel', 'Sign-in page address')}
          spellCheck={false}
          autoComplete="off"
        />
        <Button type="submit" size="xs" disabled={busy || !address}>
          <PendingLabel pending={pending?.action === 'finishSignIn'}>
            {t('components.native-chat.mcp.signIn.finish', 'Finish')}
          </PendingLabel>
        </Button>
      </div>
    </form>
  )
}

export type McpTrayListProps = {
  state: AgentSessionMcpPanelState
  agentLabel: string
  runtime: 'local' | 'remote'
  /** The chat's host, as a command that won't start names it. */
  hostName?: string
  /** Opens Orca's own sign-in to a server it signs in to itself. */
  signInWithOrca?: (server: AgentSessionMcpServer) => void
  run: (operation: McpServerAction) => void
  dismissSignIn: () => void
  openUrl: (url: string) => void
}

export function McpTrayList({
  state,
  agentLabel,
  runtime,
  hostName,
  signInWithOrca,
  run,
  dismissSignIn,
  openUrl
}: McpTrayListProps): React.JSX.Element {
  const t = useTranslate()
  const pending = state.pending
  const atRest = isTrayAtRest(state)
  const [query, setQuery] = useState('')
  // Hide rows in place so filtering preserves the remote sign-in form's draft and focus.
  const groups = groupAgentSessionMcpServers(state.servers)
  const matches = query
    ? new Set(
        state.servers.filter((server) => matchesMcpServer(query, server.name, server.orca?.url))
      )
    : null
  // Orca's group sits above the agent's own, so the list grows to keep them in view.
  const tall = state.servers.some((server) => server.source === ORCA_MCP_SOURCE)
  return (
    <>
      <div className="px-3 pb-2">
        <McpServerSearch compact query={query} onChange={setQuery} />
      </div>
      <div
        className={cn(
          'scrollbar-sleek overflow-y-auto border-t border-border py-1',
          tall ? 'max-h-80' : 'max-h-52'
        )}
      >
        {matches?.size === 0 ? (
          <p role="status" className="px-3 py-1.5 text-muted-foreground">
            {t('settings.mcpServers.noMatches', 'No matching servers')}
          </p>
        ) : null}
        {groups.map((group) => {
          // Servers the agent reports no source for are its own; under Orca's, say whose.
          const label =
            group.source !== null ? mcpSourceLabel(group.source, t) : tall ? agentLabel : undefined
          return (
            <div
              key={group.source ?? ''}
              hidden={matches !== null && !group.servers.some((server) => matches.has(server))}
            >
              {label ? (
                <p className="px-3 pt-1.5 pb-0.5 font-mono text-3xs uppercase tracking-wider text-muted-foreground">
                  {label}
                </p>
              ) : null}
              <ul role="list" aria-label={label}>
                {group.servers.map((server) => (
                  <NativeChatMcpServerRow
                    key={server.name}
                    hidden={matches !== null && !matches.has(server)}
                    server={server}
                    runtime={runtime}
                    hostName={hostName}
                    {...(signInWithOrca && server.orca?.signsIn && server.orca.url !== null
                      ? { signInWithOrca: () => signInWithOrca(server) }
                      : {})}
                    signIn={state.signIn?.server === server.name ? state.signIn : null}
                    pending={pending?.server === server.name ? pending : null}
                    busy={pending !== null}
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
    </>
  )
}
