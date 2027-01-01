// Settings › MCP servers › one server: its sign-in or connection status, its own details, which
// agents and workspaces get it, and Remove. A plugin's server keeps its details and stays; its switches still work.
import { SettingsBackButton, SettingsSubpageHeading } from '../navigation/SettingsBackButton'
import React, { useEffect, useRef, useState } from 'react'
import { Ellipsis, Loader2, LogOut, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { BotToolLogo } from '@/components/bots/apps/BotToolLogo'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import { sameBotToolSettings, type BotToolProblem } from '#shared/bot-tools'
import { isMcpServerEnabled } from '#shared/mcp-servers/mcp-servers'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isMcpMethodMissing,
  removeMcpServer,
  setMcpServerEnabled,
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
  mcpServerStatus,
  mcpServerTitle,
  mcpServerUnreadable
} from './mcp-server-words'
import { McpKeyMissingRow, McpStatusLine } from './McpServerRows'
import { McpServerLaunchGroup } from './McpServerLaunchGroup'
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

function ConnectionCheckRow({
  server,
  hostName,
  problem,
  checked,
  checking,
  onCheck
}: {
  server: McpServerView
  hostName: string
  problem: BotToolProblem | undefined
  checked: boolean
  checking: boolean
  onCheck: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const status = mcpServerStatus(server, problem, hostName, t)
  return (
    <SettingsGroup>
      <div data-settings-row="" className="flex min-h-12 items-center gap-3 py-2">
        <span className="min-w-0 flex-1 text-sm">
          {checking ? (
            <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {t('settings.mcpServers.checkingConnection', 'Checking connection…')}
            </span>
          ) : status ? (
            <McpStatusLine line={null} status={status} />
          ) : checked ? (
            <span className="text-xs text-muted-foreground">
              {t('settings.mcpServers.status.ready', 'Connection verified')}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">
              {t('settings.mcpServers.status.notChecked', 'Not checked yet')}
            </span>
          )}
        </span>
        <Button variant="outline" size="sm" disabled={checking} onClick={onCheck}>
          <RefreshCw className={checking ? 'animate-spin' : undefined} />
          {t('settings.mcpServers.checkConnection', 'Check connection')}
        </Button>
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
  const {
    list,
    problems,
    error,
    checkingProblems,
    reload,
    checkProblems,
    forgetProblem,
    applyServerEnabled
  } = useMcpServers(target)
  const agents = useMcpServerAgents(target)
  const { workspaces, closedThreadKeys } = useMcpHostWorkspaces(
    target,
    list?.projectBoundBotHomeKeys
  )
  const workspacesCatalog = useMcpHostWorkspacesCatalog(target)
  const retryPage = (): void => {
    reload()
    workspacesCatalog.retry()
  }
  const platform = useMcpHostPlatform(target)
  const [signingIn, setSigningIn] = useState<McpSignInServer | null>(null)
  const [checkedServer, setCheckedServer] = useState<McpServerView | null>(null)
  const [headerPromptCount, setHeaderPromptCount] = useState(0)
  const [removing, setRemoving] = useState(false)
  const [toggling, setToggling] = useState(false)
  const mounted = useMountedRef()
  const removingRef = useRef(false)
  const server = list?.servers.find((entry) => entry.id === serverId)
  const title = server ? mcpServerTitle(server.name) : null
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
  const enabled = isMcpServerEnabled(server)
  const toggleEnabled = (nextEnabled: boolean): void => {
    const name = mcpServerTitle(server.name)
    setToggling(true)
    void setMcpServerEnabled(target, server.id, nextEnabled)
      .then(() => {
        applyServerEnabled(server.id, nextEnabled)
        forgetProblem(server.id)
        setCheckedServer(null)
        return showMcpServerChangeToast(
          target,
          nextEnabled
            ? t('settings.mcpServers.toast.enabled', '{{name}} turned on', { name })
            : t('settings.mcpServers.toast.disabled', '{{name}} turned off', { name })
        )
      })
      .catch((caught: unknown) => {
        if (isMcpMethodMissing(caught)) {
          toast.error(
            t(
              'settings.mcpServers.toast.updateHostForToggle',
              'Update Orca on {{host}} to turn MCP servers on or off',
              { host: hostName }
            )
          )
          return
        }
        toast.error(botToolErrorMessage(caught))
      })
      .finally(() => {
        if (mounted.current) {
          setToggling(false)
        }
      })
  }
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
      <SettingsGroup>
        <div data-settings-row="" className="flex min-h-12 items-center gap-4 py-2">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">
              {t('settings.mcpServers.enabled.title', 'Enabled')}
            </span>
            <span className="block text-xs text-muted-foreground">
              {enabled
                ? t(
                    'settings.mcpServers.enabled.onDescription',
                    'Given to selected agents and workspaces on {{host}}.',
                    { host: hostName }
                  )
                : t(
                    'settings.mcpServers.enabled.offDescription',
                    'Off for all agents and workspaces. Saved settings, workspaces, and sign-in are kept.'
                  )}
            </span>
          </span>
          <Switch
            checked={enabled}
            disabled={toggling}
            pending={toggling ? 'saving' : undefined}
            aria-label={t('settings.mcpServers.enabled.title', 'Enabled')}
            onCheckedChange={toggleEnabled}
          />
        </div>
      </SettingsGroup>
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
      ) : enabled ? (
        <ConnectionCheckRow
          server={server}
          hostName={hostName}
          problem={problems[server.id]}
          checked={checkedServer !== null && sameBotToolSettings(checkedServer, server)}
          checking={checkingProblems}
          onCheck={() => {
            void checkProblems([server.id]).then((result) => {
              if (result !== null) {
                setCheckedServer(server)
              }
            })
          }}
        />
      ) : null}
      <McpServerLaunchGroup
        target={target}
        server={server}
        platform={platform}
        readOnly={plugin}
        promptHeaderCount={headerPromptCount}
        onSaved={(updated) => {
          onTitle(mcpServerTitle(updated.name))
          forgetProblem(updated.id)
          setCheckedServer(null)
        }}
      />
      {agents && agents.length > 0 ? (
        <McpServerAgentsGroup
          target={target}
          server={server}
          agents={agents}
          agentFiles={list.agentFiles}
          agentProblems={list.agentProblems}
        />
      ) : null}
      <McpServerWorkspacesGroup
        target={target}
        server={server}
        workspaces={workspaces}
        closedThreadKeys={closedThreadKeys}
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
            disabled={removing}
            onClick={() => void remove()}
          >
            <Trash2 />
            {removing
              ? t('settings.mcpServers.remove.removing', 'Removing…')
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
