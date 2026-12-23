// Settings › MCP servers › one server: its sign-in or connection status, its own details, which
// agents and workspaces get it, and Remove. A plugin's server keeps its details and stays; its switches still work.
import { SettingsBackButton, SettingsSubpageHeading } from '../navigation/SettingsBackButton'
import React, { useEffect, useRef, useState } from 'react'
import { Ellipsis, Loader2, LogOut, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { BotToolLogo } from '@/components/bots/apps/BotToolLogo'
import { botToolErrorMessage } from '@/components/bots/bot-tools-client'
import type { BotToolProblem } from '../../../../../shared/bot-tools'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  removeMcpServer,
  signOutMcpServer,
  type McpServerView
} from '@/runtime/mcp-servers/mcp-servers-client'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useMcpServers, useStableMcpTarget } from './use-mcp-servers'
import { useMcpHostPlatform, useMcpServerAgents } from './mcp-server-agents'
import { useMcpHostWorkspaces, useMcpHostWorkspacesCatalog } from './use-mcp-host-workspaces'
import {
  mcpServerKeyMissing,
  mcpServerLine,
  mcpServerNeedsSignIn,
  mcpServerTitle,
  mcpServerUnreadable
} from './mcp-server-words'
import { McpKeyMissingRow, McpStatusLine } from './McpServerRows'
import { McpServerLaunchGroup } from './McpServerLaunchGroup'
import { ConnectionCheckRow } from './McpConnectionCheckRow'
import { McpServerAccounts } from './McpServerAccounts'
import { McpServerAgentsGroup } from './McpServerAgentsGroup'
import { McpServerWorkspacesGroup } from './McpServerWorkspacesGroup'
import { McpServerSignInDialog, type McpSignInServer } from './McpServerSignInDialog'
import { showMcpServerChangeToast } from './mcp-server-change-toast'

function SignInRow({
  target,
  hostName,
  server,
  onSignIn
}: {
  target: RuntimeClientTarget
  hostName: string
  server: McpServerView
  onSignIn: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const needs = mcpServerNeedsSignIn(server)
  const unreadable = mcpServerUnreadable(server)
  const lost = unreadable || server.signIn?.state === 'lost'
  return (
    <SettingsGroup>
      <div data-settings-row="" className="flex min-h-12 items-center gap-3 py-2">
        <span className="min-w-0 flex-1 text-sm">
          {needs ? (
            <McpStatusLine
              line={
                unreadable
                  ? t(
                      'settings.mcpServers.unreadableOnHost',
                      'Saved sign-in or key can’t be opened on {{host}}',
                      { host: hostName }
                    )
                  : null
              }
              status={{
                label: lost
                  ? t('settings.mcpServers.signInAgain', 'Sign in again')
                  : t('settings.mcpServers.status.needsSignIn', 'Needs sign-in'),
                tone: 'attention',
                replacesLine: false
              }}
            />
          ) : (
            t('settings.mcpServers.status.signedIn', 'Signed in')
          )}
        </span>
        {needs ? (
          <Button variant="secondary" size="pill" onClick={onSignIn}>
            {t('settings.mcpServers.signIn', 'Sign in')}
          </Button>
        ) : (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('settings.mcpServers.signInActions', 'Sign-in actions')}
              >
                <Ellipsis className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onSignIn}>
                <RefreshCw />
                {t('settings.mcpServers.signInAgain', 'Sign in again')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() =>
                  void signOutMcpServer(target, server.id).then(
                    () =>
                      showMcpServerChangeToast(
                        target,
                        t('settings.mcpServers.toast.signedOut', 'Signed out of {{name}}', {
                          name: mcpServerTitle(server.name)
                        })
                      ),
                    (error: unknown) => toast.error(botToolErrorMessage(error))
                  )
                }
              >
                <LogOut />
                {t('settings.mcpServers.signOut', 'Sign out')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </SettingsGroup>
  )
}

export function McpServerPage({
  target: given,
  hostName,
  serverId,
  enterKey = false,
  onTitle,
  onBack
}: {
  target: RuntimeClientTarget
  hostName: string
  serverId: string
  /** Opened from the list's Enter key action: go to Headers once the details load. */
  enterKey?: boolean
  /** The breadcrumb's name once the server is read. */
  onTitle: (title: string) => void
  /** Back to the list: the server is gone, or was removed here. */
  onBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const target = useStableMcpTarget(given)
  const { list, problems, error, checkingProblems, reload, checkProblems } = useMcpServers(target)
  const agents = useMcpServerAgents(target)
  const workspaces = useMcpHostWorkspaces(target, list?.projectBoundBotHomeKeys)
  const workspacesCatalog = useMcpHostWorkspacesCatalog(target)
  const retryPage = (): void => {
    reload()
    workspacesCatalog.retry()
  }
  const platform = useMcpHostPlatform(target)
  const [signingIn, setSigningIn] = useState<McpSignInServer | null>(null)
  const [checkedId, setCheckedId] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [headerPromptCount, setHeaderPromptCount] = useState(0)
  const [removing, setRemoving] = useState(false)
  const mounted = useMountedRef()
  const removingRef = useRef(false)
  const [accountId, setAccountId] = useState<string | null>(null)
  const root = list?.servers.find((entry) => entry.id === serverId)
  const accounts = root?.accountGroup
    ? (list?.servers.filter((entry) => entry.accountGroup === root.accountGroup) ?? [])
    : root
      ? [root]
      : []
  const server = accounts.find((entry) => entry.id === accountId) ?? root
  const selectAccount = (id: string): void => {
    setCheckedId(null)
    setHeaderPromptCount(0)
    setAccountId(id)
  }
  const title = root ? mcpServerTitle(root.name) : null
  const fallbackTitle = t('settings.mcpServers.serverFallbackTitle', 'MCP server')
  useEffect(() => {
    onTitle(title ?? fallbackTitle)
  }, [title, fallbackTitle, onTitle])
  useEffect(() => {
    if (enterKey) {
      setHeaderPromptCount((count) => count + 1)
    }
  }, [enterKey])
  const gone = list !== null && !server
  useEffect(() => {
    if (gone) {
      onBack()
    }
  }, [gone, onBack])

  const backLabel = t('settings.mcpServers.backToList', 'Back to MCP servers')
  if (!server || !list) {
    return (
      <div className="space-y-3 px-1" role="status">
        <SettingsSubpageHeading title={fallbackTitle} label={backLabel} onBack={onBack} />
        {error ? (
          <>
            <p className="text-sm text-destructive">{error}</p>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={retryPage}>
                <RefreshCw />
                {t('settings.mcpServers.retry', 'Retry')}
              </Button>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            <span>{t('settings.mcpServers.loading', 'Reading MCP servers…')}</span>
          </div>
        )}
      </div>
    )
  }
  const plugin = server.plugin !== undefined
  const remove = async (): Promise<void> => {
    if (removingRef.current) {
      return
    }
    removingRef.current = true
    setRemoving(true)
    const name = mcpServerTitle(server.name)
    void confirm({
      title: t('settings.mcpServers.remove.title', 'Remove {{name}}?', { name }),
      description: t(
        'settings.mcpServers.remove.line',
        'New sessions on {{host}} won’t have it. Its saved values and sign-in are deleted.',
        { host: hostName }
      ),
      confirmLabel: t('settings.mcpServers.remove.confirm', 'Remove'),
      confirmVariant: 'destructive'
    })
      .then(async (ok) => {
        if (!ok) {
          return
        }
        await removeMcpServer(target, server.id)
        if (mounted.current) {
          if (server.id !== serverId) {
            selectAccount(serverId)
            reload()
            return
          }
          onBack()
        }
        void showMcpServerChangeToast(
          target,
          t('settings.mcpServers.toast.removed', '{{name}} removed', { name })
        )
      })
      .catch((caught: unknown) => {
        toast.error(botToolErrorMessage(caught))
      })
      .finally(() => {
        removingRef.current = false
        setRemoving(false)
      })
  }
  const subtitle = plugin ? (server.plugin?.name ?? '') : mcpServerLine(server)
  const problem: BotToolProblem | undefined = problems[server.id]
  const keyMissing = mcpServerKeyMissing(server)

  return (
    <>
      {error ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3"
          role="alert"
        >
          <p className="min-w-0 flex-1 text-sm text-destructive">{error}</p>
          <Button variant="outline" size="sm" onClick={retryPage}>
            <RefreshCw />
            {t('settings.mcpServers.retry', 'Retry')}
          </Button>
        </div>
      ) : null}
      <div className="flex items-center gap-4 pb-2">
        <SettingsBackButton label={backLabel} onBack={onBack} />
        <BotToolLogo name={server.name} detail={server.detail} size="lg" />
        <div className="min-w-0 space-y-1">
          <h2 className="truncate text-2xl leading-tight font-semibold" title={title ?? undefined}>
            {title}
          </h2>
          <p
            className="truncate font-mono text-xs text-muted-foreground"
            title={plugin ? subtitle : server.detail}
          >
            {subtitle}
          </p>
        </div>
      </div>
      {list.supportsAccounts && server.transport === 'http' && !plugin ? (
        <McpServerAccounts
          target={target}
          platform={platform}
          servers={list.servers}
          accounts={accounts}
          server={server}
          editing={editing}
          onSelect={selectAccount}
          onAdded={(added) => {
            selectAccount(added.id)
            reload()
            if (mcpServerNeedsSignIn(added)) {
              setSigningIn(added)
            }
          }}
        />
      ) : null}
      {keyMissing ? (
        <McpKeyMissingRow
          onEnterKey={!plugin ? () => setHeaderPromptCount((count) => count + 1) : undefined}
        />
      ) : server.signIn ? (
        <SignInRow
          target={target}
          hostName={hostName}
          server={server}
          onSignIn={() => setSigningIn({ id: server.id, name: server.name, detail: server.detail })}
        />
      ) : (
        <ConnectionCheckRow
          server={server}
          hostName={hostName}
          problem={problem}
          checked={checkedId === server.id}
          checking={checkingProblems}
          onCheck={() => {
            void checkProblems([server.id]).then((result) => {
              if (result !== null) {
                setCheckedId(server.id)
              }
            })
          }}
        />
      )}
      <McpServerLaunchGroup
        key={`connection-${server.id}`}
        target={target}
        server={server}
        platform={platform}
        readOnly={plugin}
        onEditing={setEditing}
        promptHeaderCount={headerPromptCount}
        onSaved={(updated) => {
          if (updated.id === serverId) {
            onTitle(mcpServerTitle(updated.name))
          }
        }}
      />
      {agents && agents.length > 0 ? (
        <McpServerAgentsGroup
          key={`agents-${server.id}`}
          target={target}
          server={server}
          agents={agents}
          agentFiles={list.agentFiles}
          agentProblems={list.agentProblems}
        />
      ) : null}
      <McpServerWorkspacesGroup
        accounts={accounts}
        target={target}
        server={server}
        workspaces={workspaces}
        loading={workspacesCatalog.loading}
        retrying={workspacesCatalog.retrying}
        onRetry={workspacesCatalog.canRetry ? workspacesCatalog.retry : undefined}
      />
      {plugin ? null : (
        <div>
          <Button
            variant="ghost-destructive"
            size="sm"
            className="-ml-3"
            disabled={removing || editing}
            onClick={() => void remove()}
          >
            <Trash2 />
            {removing
              ? t('settings.mcpServers.remove.removing', 'Removing…')
              : accounts.length > 1
                ? t('settings.mcpServers.accounts.remove', 'Remove account')
                : t('settings.mcpServers.remove.button', 'Remove server')}
          </Button>
        </div>
      )}
      <McpServerSignInDialog
        target={target}
        hostName={hostName}
        server={signingIn}
        onClose={() => setSigningIn(null)}
      />
    </>
  )
}
