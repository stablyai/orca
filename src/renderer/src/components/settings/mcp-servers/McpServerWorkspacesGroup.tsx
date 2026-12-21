// A server page's Workspaces: one checklist of the host's repos and folders, then the ones added
// later. Everything checked reads "All workspaces", one unchecked "All but …", later off "Only …".
import React, { useRef, useState } from 'react'
import { Bot, Folder, FolderGit2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { botToolErrorMessage } from '@/components/bots/bot-tools-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { McpServerWorkspaces } from '../../../../../shared/mcp-servers/mcp-servers'
import {
  setMcpServerWorkspaces,
  type McpServerView
} from '@/runtime/mcp-servers/mcp-servers-client'
import { SettingsGroup, SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import type { McpHostWorkspace } from './use-mcp-host-workspaces'
import {
  isMcpWorkspaceOn,
  summarizeMcpWorkspaces,
  withMcpWorkspace,
  withMcpWorkspacesLater
} from './mcp-server-workspace-choice'
import { mcpServerTitle, mcpWorkspacesSummaryText } from './mcp-server-words'
import { showMcpServerChangeToast } from './mcp-server-change-toast'

function CheckRow({
  id,
  checked,
  disabled = false,
  onChange,
  children
}: {
  id: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div data-settings-row="" className="flex min-h-11 items-center gap-3 py-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onChange(next === true)}
      />
      <label htmlFor={id} className="flex min-w-0 flex-1 items-center gap-2 text-sm">
        {children}
      </label>
    </div>
  )
}

export function McpServerWorkspacesGroup({
  target,
  server,
  workspaces,
  loading = false,
  retrying = false,
  onRetry
}: {
  target: RuntimeClientTarget
  server: McpServerView
  workspaces: readonly McpHostWorkspace[]
  /** True only while the host's workspace list is still loading. */
  loading?: boolean
  retrying?: boolean
  onRetry?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const botsEnabled = useBotsEnabled()
  const bots = useBots(botsEnabled)
  const hostId = getRuntimeTargetHostId(target)
  const botHomes = new Set<string>(
    bots
      .filter((bot) => bot.hostId === hostId)
      .map((bot) => folderWorkspaceKey(bot.folderWorkspaceId))
  )
  // Clicks made before the host answers build on each other, then save one after another; each
  // sends the choice it was made from, so the host keeps what another client saved meanwhile.
  const [pending, setPending] = useState<McpServerWorkspaces | null>(null)
  const pendingRef = useRef<McpServerWorkspaces | null>(null)
  const writes = useRef<{ tail: Promise<unknown>; count: number }>({
    tail: Promise.resolve(),
    count: 0
  })
  const chosen = pending ?? server.workspaces
  const summary = mcpWorkspacesSummaryText(summarizeMcpWorkspaces(chosen, workspaces), t)
  const save = (next: McpServerWorkspaces): void => {
    const base = pendingRef.current ?? server.workspaces
    pendingRef.current = next
    setPending(next)
    const queue = writes.current
    queue.count += 1
    queue.tail = queue.tail
      .then(() => setMcpServerWorkspaces(target, server.id, next, base))
      .then(
        (saved) =>
          showMcpServerChangeToast(
            target,
            t('settings.mcpServers.toast.workspaces', '{{name}}: {{workspaces}}', {
              name: mcpServerTitle(server.name),
              workspaces: mcpWorkspacesSummaryText(
                summarizeMcpWorkspaces(saved.workspaces, workspaces),
                t
              )
            })
          ),
        (error: unknown) => toast.error(botToolErrorMessage(error))
      )
      .finally(() => {
        queue.count -= 1
        if (queue.count === 0) {
          pendingRef.current = null
          setPending(null)
        }
      })
  }
  const title = t('settings.mcpServers.workspaces.title', 'Workspaces')
  return (
    <SettingsGroup
      title={title}
      description={
        botsEnabled ? (
          <>
            {summary}
            {/* Why: a bot takes these servers only once its own switch is on, even when checked here. */}
            <span className="block">
              {t(
                'settings.mcpServers.workspaces.botsHint',
                'Bots also need “{{setting}}” on in each bot’s Tools settings.',
                { setting: t('settings.bots.tools.hostMcp', 'Your MCP servers') }
              )}
            </span>
          </>
        ) : (
          summary
        )
      }
      action={
        loading && onRetry ? (
          <Button variant="ghost" size="xs" disabled={retrying} onClick={onRetry}>
            <RefreshCw className={retrying ? 'size-3.5 animate-spin' : 'size-3.5'} />
            {t('settings.mcpServers.retry', 'Retry')}
          </Button>
        ) : undefined
      }
    >
      {workspaces.length > 0 ? (
        <SettingsGroupScrollRows rowCount={workspaces.length} label={title}>
          {workspaces.map((workspace) => (
            <CheckRow
              key={workspace.key}
              id={`mcp-workspace-${workspace.key}`}
              checked={isMcpWorkspaceOn(chosen, workspace.key)}
              onChange={(on) => save(withMcpWorkspace(chosen, workspace.key, on))}
            >
              {workspace.kind === 'repo' ? (
                <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
              ) : botHomes.has(workspace.key) ? (
                <>
                  <Bot aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <span className="sr-only">{t('bots.workspaces.botHeader', 'Bot')}</span>
                </>
              ) : (
                <Folder className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate" title={workspace.name}>
                {workspace.name}
              </span>
            </CheckRow>
          ))}
        </SettingsGroupScrollRows>
      ) : null}
      <CheckRow
        id="mcp-workspaces-later"
        checked={chosen.later}
        // Only lock out while workspaces are still loading; a host with zero workspaces can still flip it.
        disabled={loading}
        onChange={(later) =>
          save(
            withMcpWorkspacesLater(
              chosen,
              workspaces.map((workspace) => workspace.key),
              later
            )
          )
        }
      >
        {t('settings.mcpServers.workspaces.later', 'Workspaces added later')}
      </CheckRow>
    </SettingsGroup>
  )
}
