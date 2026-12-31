// Repository settings › MCP servers, on a host that serves them: which of the host's servers are on in
// this repo/folder (the same Workspaces choice a server's page edits), then the servers its own files define.
import React, { useState } from 'react'
import { ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { BotToolLogo } from '@/components/bots/apps/BotToolLogo'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import { isMcpServerEnabled } from '#shared/mcp-servers/mcp-servers'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  setMcpServerWorkspaces,
  type McpServerView
} from '@/runtime/mcp-servers/mcp-servers-client'
import {
  SettingsGroup,
  SettingsGroupScrollRows,
  SettingsGroupSubsection
} from '../../section-layout/SettingsGroup'
import { useMcpServers, useStableMcpTarget } from '../../mcp-servers/use-mcp-servers'
import { isMcpWorkspaceOn, withMcpWorkspace } from '../../mcp-servers/mcp-server-workspace-choice'
import {
  mcpServerKeyMissing,
  mcpServerLine,
  mcpServerNeedsSignIn,
  mcpServerStatus,
  mcpServerTitle,
  type McpRowStatus
} from '../../mcp-servers/mcp-server-words'
import { McpAddServerRow, McpStatusLine } from '../../mcp-servers/McpServerRows'
import { McpServersAddDialog } from '../../mcp-servers/McpServersAddDialog'
import {
  McpServerSignInDialog,
  type McpSignInServer
} from '../../mcp-servers/McpServerSignInDialog'
import { showMcpServerChangeToast } from '../../mcp-servers/mcp-server-change-toast'
import { useSettingsHostLabel } from '../../host-scope/use-host-setting'
import { useRepoMcpConfigs } from './use-repo-mcp-configs'
import { McpConfigFileRow } from './McpConfigFileRow'
import { openMcpServersSettings } from '../../navigation/open-mcp-servers-settings'

function ServerRow({
  name,
  logoName,
  detail,
  line,
  status,
  dimmed = false,
  onOpen,
  control
}: {
  name: string
  logoName?: string
  detail?: string
  line: string
  status?: McpRowStatus | null
  dimmed?: boolean
  onOpen?: () => void
  control?: React.ReactNode
}): React.JSX.Element {
  const body = (
    <span className={cn('flex min-w-0 flex-1 items-center gap-3', dimmed && 'opacity-60')}>
      <BotToolLogo name={logoName ?? name} detail={detail} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm leading-5 font-medium" title={name}>
          {name}
        </span>
        {status !== undefined ? (
          <McpStatusLine line={line} status={status} />
        ) : (
          <span className="block truncate text-xs leading-4 text-muted-foreground" title={line}>
            {line}
          </span>
        )}
      </span>
    </span>
  )
  return (
    <div data-settings-row="">
      <div className="flex min-h-[42px] items-center gap-3">
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {body}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-3">{body}</div>
        )}
        {control}
      </div>
    </div>
  )
}

export function McpRepoServersSection({
  repo,
  target: given
}: {
  repo: Repo
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const isFolder = isFolderRepo(repo)
  const target = useStableMcpTarget(given)
  const hostName = useSettingsHostLabel(target)
  const { list, error, refreshing, refresh } = useMcpServers(target)
  const files = useRepoMcpConfigs(repo)
  const [adding, setAdding] = useState(false)
  const [signingIn, setSigningIn] = useState<McpSignInServer | null>(null)
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(new Set())
  const servers = list?.servers ?? []
  const fileServers = files.visibleConfigs.flatMap((config) =>
    config.status === 'valid' ? config.servers.map((server) => ({ server, config })) : []
  )
  // Each file that gives servers gets its Open; one Orca can't read says why, as MCP configs does.
  const contributing = files.visibleConfigs.filter(
    (config) => config.status === 'valid' && config.servers.length > 0
  )
  const broken = files.visibleConfigs.filter(
    (config) => config.status !== 'valid' || config.readError
  )

  const setOn = (server: McpServerView, on: boolean): void => {
    setSavingIds((current) => new Set([...current, server.id]))
    void setMcpServerWorkspaces(
      target,
      server.id,
      withMcpWorkspace(server.workspaces, repo.id, on),
      server.workspaces
    )
      .then(() =>
        showMcpServerChangeToast(
          target,
          on
            ? t('settings.mcpServers.toast.repoOn', '{{name}} turned on in {{repo}}', {
                name: mcpServerTitle(server.name),
                repo: repo.displayName
              })
            : t('settings.mcpServers.toast.repoOff', '{{name}} turned off in {{repo}}', {
                name: mcpServerTitle(server.name),
                repo: repo.displayName
              })
        )
      )
      .catch((caught: unknown) => toast.error(botToolErrorMessage(caught)))
      .finally(() =>
        setSavingIds((current) => {
          const next = new Set(current)
          next.delete(server.id)
          return next
        })
      )
  }

  const handleRefresh = (): void => {
    refresh()
    void files.loadConfigs()
  }
  const isBusyRefreshing = refreshing || files.loading
  const onTitle = isFolder
    ? t('settings.mcpServers.folder.on', 'On in this folder')
    : t('settings.mcpServers.repo.on', 'On in this repo')
  const filesTitle = isFolder
    ? t('settings.mcpServers.folder.files', 'From this folder’s files')
    : t('settings.mcpServers.repo.files', 'From this repo’s files')

  return (
    <SettingsGroup
      wrapAction
      title={t('settings.mcpServers.title', 'MCP servers')}
      description={t(
        'settings.mcpServers.repo.inheritedDescription',
        'Inherit servers enabled for all workspaces on {{host}}. Override individual servers below.',
        { host: hostName }
      )}
      action={
        <span className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="xs" onClick={() => openMcpServersSettings(target)}>
            <ExternalLink className="size-3.5" />
            {t('settings.mcpServers.repo.manageGlobal', 'Manage global')}
          </Button>
          <Button variant="ghost" size="xs" disabled={isBusyRefreshing} onClick={handleRefresh}>
            <RefreshCw className={isBusyRefreshing ? 'size-3.5 animate-spin' : 'size-3.5'} />
            {t('settings.mcpServers.refresh', 'Refresh')}
          </Button>
        </span>
      }
    >
      <SettingsGroupSubsection title={onTitle}>
        {error ? (
          <div
            data-settings-row=""
            className="flex flex-wrap items-center justify-between gap-2 py-2"
          >
            <p className="min-w-0 flex-1 text-xs text-destructive" role="alert">
              {error}
            </p>
            <Button variant="outline" size="xs" onClick={refresh}>
              <RefreshCw />
              {t('settings.mcpServers.retry', 'Retry')}
            </Button>
          </div>
        ) : null}
        {list === null && !error ? (
          <div
            data-settings-row=""
            className="flex items-center gap-2 py-3 text-xs text-muted-foreground"
            role="status"
          >
            <Loader2 className="size-3.5 animate-spin" />
            <span>{t('settings.mcpServers.loading', 'Reading MCP servers…')}</span>
          </div>
        ) : null}
        <SettingsGroupScrollRows preserveRowState rowCount={servers.length} label={onTitle}>
          {servers.map((server) => {
            const title = mcpServerTitle(server.name)
            const isGloballyDisabled = !isMcpServerEnabled(server)
            const status = isGloballyDisabled
              ? null
              : mcpServerStatus(server, undefined, hostName, t)
            const needsSignIn = !isGloballyDisabled && mcpServerNeedsSignIn(server)
            const keyMissing = !isGloballyDisabled && mcpServerKeyMissing(server)
            const saving = savingIds.has(server.id)
            const isOn = isMcpWorkspaceOn(server.workspaces, repo.id)
            const isInherited =
              isOn && server.workspaces.later && !server.workspaces.on.includes(repo.id)
            const isExcluded = server.workspaces.later && server.workspaces.off.includes(repo.id)
            const scopeLabel = isGloballyDisabled
              ? t('settings.mcpServers.repo.scopeDisabledGlobally', 'Disabled globally')
              : isInherited
                ? t('settings.mcpServers.repo.scopeInherited', 'Inherited')
                : isExcluded
                  ? t('settings.mcpServers.repo.scopeOffHere', 'Off here')
                  : isOn
                    ? t('settings.mcpServers.repo.scopeOnlyHere', 'Project override')
                    : null
            return (
              <ServerRow
                key={server.id}
                name={title}
                logoName={server.name}
                detail={server.detail}
                line={server.plugin ? server.plugin.name : mcpServerLine(server)}
                status={status}
                dimmed={isGloballyDisabled}
                onOpen={() => openMcpServersSettings(target, server.id)}
                control={
                  <span className="flex shrink-0 items-center gap-2">
                    {scopeLabel ? (
                      <span className="text-xs text-muted-foreground">{scopeLabel}</span>
                    ) : null}
                    {needsSignIn ? (
                      <Button
                        variant="secondary"
                        size="pill"
                        onClick={() =>
                          setSigningIn({ id: server.id, name: server.name, detail: server.detail })
                        }
                      >
                        {t('settings.mcpServers.signIn', 'Sign in')}
                      </Button>
                    ) : keyMissing && !server.plugin ? (
                      <Button
                        variant="secondary"
                        size="pill"
                        onClick={() =>
                          openMcpServersSettings(target, server.id, { enterKey: true })
                        }
                      >
                        {t('bots.toolApp.enterKey', 'Enter key')}
                      </Button>
                    ) : null}
                    <Switch
                      checked={!isGloballyDisabled && isOn}
                      disabled={isGloballyDisabled || saving}
                      pending={saving ? 'saving' : undefined}
                      aria-label={title}
                      onCheckedChange={(on) => setOn(server, on)}
                    />
                  </span>
                }
              />
            )
          })}
        </SettingsGroupScrollRows>
        <McpAddServerRow
          label={
            isFolder
              ? t('settings.mcpServers.folder.add', 'Add a server for this folder')
              : t('settings.mcpServers.repo.add', 'Add a server for this repo')
          }
          disabled={list === null}
          onOpen={() => {
            if (list !== null) {
              setAdding(true)
            }
          }}
        />
      </SettingsGroupSubsection>
      {fileServers.length > 0 || broken.length > 0 || files.inspectionUnavailableMessage ? (
        <SettingsGroupSubsection
          title={filesTitle}
          action={
            contributing.length > 0 ? (
              <span className="flex flex-wrap items-center gap-1">
                {contributing.map((config) => (
                  <Button
                    key={config.candidate.relativePath}
                    variant="ghost"
                    size="xs"
                    onClick={() => files.handleOpen(config)}
                  >
                    <ExternalLink />
                    {t('settings.mcpServers.repo.open', 'Open {{file}}', {
                      file: config.candidate.relativePath
                    })}
                  </Button>
                ))}
              </span>
            ) : undefined
          }
        >
          <SettingsGroupScrollRows
            preserveRowState
            rowCount={fileServers.length + broken.length}
            label={filesTitle}
          >
            {fileServers.map(({ server, config }) => {
              const detailText =
                (server.url ?? server.command)?.replace(/^https?:\/\//i, '').trim() ||
                server.issue ||
                t('settings.mcp.invalidServer', 'Invalid server')
              const invalidStatus: McpRowStatus | undefined =
                server.status === 'invalid' || server.issue
                  ? {
                      label: server.issue ?? t('settings.mcp.invalidServer', 'Invalid server'),
                      tone: 'failed',
                      replacesLine: false
                    }
                  : undefined
              return (
                <ServerRow
                  key={`${config.candidate.relativePath}:${server.name}`}
                  name={server.name}
                  detail={server.url}
                  line={
                    invalidStatus
                      ? config.candidate.relativePath
                      : `${detailText} · ${config.candidate.relativePath}`
                  }
                  status={invalidStatus}
                />
              )
            })}
            {broken.map((config) => (
              <McpConfigFileRow
                key={config.candidate.relativePath}
                config={config}
                onOpen={files.handleOpen}
              />
            ))}
          </SettingsGroupScrollRows>
          {files.inspectionUnavailableMessage ? (
            <p data-settings-row="" className="text-xs text-muted-foreground">
              {files.inspectionUnavailableMessage}
            </p>
          ) : null}
        </SettingsGroupSubsection>
      ) : null}
      {list !== null ? (
        <McpServersAddDialog
          target={target}
          servers={list.servers}
          open={adding}
          onOpenChange={setAdding}
          onSignIn={setSigningIn}
          workspaces={{ later: false, on: [repo.id], off: [] }}
          onManage={(server) => openMcpServersSettings(target, server.id)}
        />
      ) : null}
      <McpServerSignInDialog
        target={target}
        hostName={hostName}
        server={signingIn}
        onClose={() => setSigningIn(null)}
      />
    </SettingsGroup>
  )
}
