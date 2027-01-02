import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { StaleMcpTerminalPane } from '#shared/rpc-contract/mcp-servers-rpc-results'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { getProjectGroupExecutionHostIdForRows } from '#shared/sidebar-list/hosts/host-filtering'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '#shared/workspace-layout/terminal-surface-id'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { readNotificationPaneTitle } from '@/components/terminal-pane/notifications/read-notification-pane-title'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { findRepoOfWorktree } from '@/store/repos/repo-host-identity'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreEntry } from '@/store/use-app-store-keys'

function terminalRows(target: RuntimeClientTarget, panes: StaleMcpTerminalPane[]) {
  const state = useAppStore.getState()
  const executionHostId = getRuntimeTargetHostId(target)
  return panes.map((pane) => {
    const { worktreeId, leafId, busy } = pane
    const tabId =
      target.kind === 'environment' && !isWebTerminalSurfaceTabId(pane.tabId)
        ? toWebTerminalSurfaceTabId(pane.tabId)
        : pane.tabId
    const workspace = state.getKnownWorktreeById(worktreeId, executionHostId)
    const groupId = projectGroupIdFromRepoId(workspace?.repoId)
    const project = groupId
      ? state.projectGroups.find(
          (g) =>
            g.id === groupId &&
            getProjectGroupExecutionHostIdForRows(g, LOCAL_EXECUTION_HOST_ID) === executionHostId
        )?.name
      : workspace && findRepoOfWorktree(state.repos, workspace)?.displayName
    const root = state.terminalLayoutsByTabId[tabId]?.root
    const position = root?.type === 'split' ? collectLeafIds(root).indexOf(leafId) + 1 : 0
    const name =
      state.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.customTitle?.trim() ||
      readNotificationPaneTitle(state, worktreeId, makePaneKey(tabId, leafId)) ||
      formatAgentTypeLabel(
        pane.agent,
        translate('components.tabGroup.splitPaneLanding.terminal', 'Terminal')
      )
    const path = [
      project,
      workspace && resolveWorktreeDisplayName(workspace),
      position
        ? translate('settings.mcpServers.toast.pane', 'Pane {{number}}', { number: position })
        : null
    ]
      .filter(Boolean)
      .join(' / ')
    const status =
      busy === null
        ? translate('settings.mcpServers.toast.unknown', 'Unknown')
        : busy
          ? translate('statusBar.attention.busy', 'Busy')
          : translate('accounts.claude.switchSessions.idle', 'Idle')
    return { address: { executionHostId, worktreeId, tabId, leafId }, name, path, status }
  })
}

type Rows = ReturnType<typeof terminalRows>
type Refresh = () => Promise<boolean>

async function jump(address: Rows[number]['address']): Promise<void> {
  const shown = await import('@/lib/workspace/activation/reveal-terminal-pane')
    .then(({ revealTerminalPaneUntilShown }) => revealTerminalPaneUntilShown(address))
    .catch(() => false)
  if (!shown) {
    toast.error(
      translate(
        'components.agentNotes.selectedTerminalUnavailable',
        'The selected terminal is no longer available.'
      )
    )
  }
}

export function staleMcpTerminalMenu(
  message: string,
  target: RuntimeClientTarget,
  panes: StaleMcpTerminalPane[],
  refresh: Refresh
): React.JSX.Element {
  return (
    <>
      {message}
      {/* Sonner otherwise restores focus to the trigger when focus moves within the portaled menu. */}
      <div onFocus={(event) => event.stopPropagation()} onBlur={(event) => event.stopPropagation()}>
        <StaleMcpTerminalMenu rows={terminalRows(target, panes)} refresh={refresh} />
      </div>
    </>
  )
}

function StaleMcpTerminalMenu({
  rows,
  refresh
}: {
  rows: Rows
  refresh: Refresh
}): React.JSX.Element {
  const t = useTranslate()
  const [probe, setProbe] = useState<{ rows: Rows; failed: boolean }>()
  const jumping = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [gap, setGap] = useState(8)

  const retry = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(retry.current), [])
  useEffect(() => {
    const recheck = (): void => {
      window.clearTimeout(retry.current)
      retry.current = window.setTimeout(() => void refresh(), 250)
    }
    const tabs = new Set(rows.map((row) => row.address.tabId))
    const stops = Array.from(tabs, (id) => subscribeAppStoreEntry('ptyIdsByTabId', id, recheck))
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [rows, refresh])

  function onOpenChange(open: boolean): void {
    if (!open) {
      return
    }
    const button = trigger.current
    const card = button?.closest('[data-sonner-toast]')
    if (card && button) {
      setGap(button.getBoundingClientRect().top - card.getBoundingClientRect().top + 8)
    }
    const pending = { rows, failed: false }
    setProbe(pending)
    void refresh().then((ok) => {
      if (!ok) {
        setProbe((active) => (active === pending ? { rows, failed: true } : active))
      }
    })
  }
  return (
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} type="button" size="inline" variant="link-underlined">
          {t('settings.mcpServers.toast.showAffected', 'Show affected terminals ({{number}})', {
            number: rows.length
          })}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        sideOffset={gap}
        collisionPadding={8}
        align="start"
        className="w-80 max-w-[calc(100vw-2rem)]"
        onCloseAutoFocus={(event) => {
          if (jumping.current) {
            event.preventDefault()
            jumping.current = false
          }
        }}
      >
        {probe?.rows === rows ? (
          <DropdownMenuItem disabled>
            {probe.failed
              ? t('settings.mcpServers.toast.checkFailed', 'Couldn’t check terminals. Try again.')
              : t('settings.mcpServers.toast.checking', 'Checking…')}
          </DropdownMenuItem>
        ) : (
          rows.map(({ address, name, path, status }) => (
            <DropdownMenuItem
              key={address.leafId}
              textValue={name}
              onSelect={() => {
                jumping.current = true
                void jump(address)
              }}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium" title={name}>
                  {name}
                </span>
                {path && (
                  <span className="block truncate text-xs text-muted-foreground" title={path}>
                    {path}
                  </span>
                )}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{status}</span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
