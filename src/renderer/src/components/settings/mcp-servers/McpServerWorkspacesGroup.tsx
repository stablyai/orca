// A server page's Workspaces: one checklist of the host's repos and folders, then the ones added
// later. Everything checked reads "All workspaces", one unchecked "All but …", later off "Only …".
import React, { useRef, useState } from 'react'
import { Folder, FolderGit2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import { useBotsEnabled } from '@/lib/bot-catalog'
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
import { McpAccountPicker } from './McpServerAccounts'
import { showMcpServerChangeToast } from './mcp-server-change-toast'

const NO_ACCOUNTS: readonly McpServerView[] = []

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
  accounts = NO_ACCOUNTS,
  workspaces,
  loading = false,
  retrying = false,
  onRetry
}: {
  target: RuntimeClientTarget
  server: McpServerView
  accounts?: readonly McpServerView[]
  workspaces: readonly McpHostWorkspace[]
  /** True only while the host's workspace list is still loading. */
  loading?: boolean
  retrying?: boolean
  onRetry?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const botsEnabled = useBotsEnabled()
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
  const [assigning, setAssigning] = useState(false)
  const picker = (key: string | null, label: string): React.JSX.Element => {
    const current = accounts.find((account) =>
      key === null ? account.workspaces.later : isMcpWorkspaceOn(account.workspaces, key)
    )
    return (
      <McpAccountPicker
        label={label}
        accounts={accounts}
        allowOff
        disabled={assigning || (key === null && loading)}
        value={current?.id ?? 'off'}
        onChange={(id) => {
          const account = id === 'off' ? current : accounts.find((entry) => entry.id === id)
          if (!account || assigning) {
            return
          }
          const base = account.workspaces
          const next =
            key === null
              ? withMcpWorkspacesLater(
                  base,
                  workspaces.map((workspace) => workspace.key),
                  id !== 'off'
                )
              : withMcpWorkspace(base, key, id !== 'off')
          setAssigning(true)
          void setMcpServerWorkspaces(target, account.id, next, base)
            .then(() =>
              showMcpServerChangeToast(
                target,
                t('settings.mcpServers.accounts.saved', 'Workspace accounts updated')
              )
            )
            .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
            .finally(() => setAssigning(false))
        }}
      />
    )
  }
  const multiple = accounts.length > 1
  const laterLabel = t('settings.mcpServers.workspaces.later', 'Workspaces added later')
  const description = multiple
    ? t(
        'settings.mcpServers.accounts.choose',
        'Choose one account per workspace. Agent settings apply to the selected account.'
      )
    : summary
  const title = t('settings.mcpServers.workspaces.title', 'Workspaces')
  return (
    <SettingsGroup
      title={title}
      description={
        botsEnabled ? (
          <>
            {description}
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
          description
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
          {workspaces.map((workspace) =>
            multiple ? (
              <div
                data-settings-row=""
                key={workspace.key}
                className="flex min-h-11 items-center gap-3 py-2"
              >
                {workspace.kind === 'repo' ? (
                  <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <Folder className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate text-sm" title={workspace.name}>
                  {workspace.name}
                </span>
                {picker(workspace.key, workspace.name)}
              </div>
            ) : (
              <CheckRow
                key={workspace.key}
                id={`mcp-workspace-${workspace.key}`}
                checked={isMcpWorkspaceOn(chosen, workspace.key)}
                onChange={(on) => save(withMcpWorkspace(chosen, workspace.key, on))}
              >
                {workspace.kind === 'repo' ? (
                  <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <Folder className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate" title={workspace.name}>
                  {workspace.name}
                </span>
              </CheckRow>
            )
          )}
        </SettingsGroupScrollRows>
      ) : null}
      {multiple ? (
        <div data-settings-row="" className="flex min-h-11 items-center justify-between gap-3 py-2">
          <span className="text-sm">{laterLabel}</span>
          {picker(null, laterLabel)}
        </div>
      ) : (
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
          {laterLabel}
        </CheckRow>
      )}
    </SettingsGroup>
  )
}
