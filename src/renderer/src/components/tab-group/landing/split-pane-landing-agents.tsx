import { Suspense, useState } from 'react'
import { Bot, ChevronDown } from 'lucide-react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { useAppStore } from '../../../store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { getRuntimeAgentInventoryKey } from '@/store/slices/agent-inventory/runtime-agent-inventory-key'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import { canConnectSshStatus } from '@/ssh/ssh-connection-recoverability'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { getDetectionTargetIdentityForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { CommandEmpty, CommandGroup, CommandItem } from '@/components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { DropdownMenuLateItemsFocus } from '@/components/ui/dropdown-menu-late-items-focus'
import { useNewTabAgentMenuRows } from '../../agent/launch-menu/use-new-tab-agent-menu-rows'
import { useTabAgentMenuLaunch } from '../../agent/launch-menu/use-tab-agent-menu-launch'

const QuickLaunchAgentMenuItems = lazy(() =>
  import('../../agent/launch-menu/AgentMenuItems').then((module) => ({
    default: module.QuickLaunchAgentMenuItems
  }))
)
import {
  rowId,
  rowLabel,
  rowStatusLabel
} from '../../agent/launch-menu/agent-menu-row-presentation'
import {
  readNewAgentTabDefault,
  resolveTerminalAgentTabShortcut
} from '../../terminal/keyboard-shortcuts/terminal-agent-tab-shortcut'
import { launchAgentTabShortcut } from '../../terminal/keyboard-shortcuts/agent-tab-shortcut-launch'
import {
  LandingItemShortcut,
  landingQueryMatches,
  useLandingResultsChange
} from './split-pane-landing-item'

/** The default agent, launched exactly as the New Agent shortcut would launch it; the chevron
 *  opens the + menu's agent list for any other. */
export function LandingDefaultAgentItem({
  worktreeId,
  groupId,
  pickerOpen,
  onPickerOpenChange,
  onPickerClosed
}: {
  worktreeId: string
  groupId: string
  pickerOpen: boolean
  onPickerOpenChange: (open: boolean) => void
  /** Hands focus back to the search field instead of Radix's trigger restore. */
  onPickerClosed: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const pickerMounted = useLatchedOpen(pickerOpen)
  // Host statuses decide whether the default opens as chat; the live route reads them from their owner.
  const defaultAgent = useAppStoreWithHostStatuses((state) =>
    readNewAgentTabDefault(state, worktreeId)
  )
  const shortcut = useOptionalShortcutLabel('tab.newAgent')
  const agentLabel = defaultAgent
    ? (getAgentCatalog().find((entry) => entry.id === defaultAgent)?.label ?? defaultAgent)
    : null
  const label = agentLabel
    ? t('components.tabGroup.splitPaneLanding.newNamedAgent', 'New {{agent}} agent', {
        agent: agentLabel
      })
    : t('components.tabGroup.splitPaneLanding.newAgent', 'New Agent')

  const launchDefault = (): void => {
    const resolved = resolveTerminalAgentTabShortcut({
      activeWorktreeId: worktreeId,
      keybindings: useAppStore.getState().keybindings,
      matchShortcut: (actionId) => actionId === 'tab.newAgent'
    })
    const detectionTarget = getDetectionTargetIdentityForWorktree(
      useAppStore.getState(),
      worktreeId
    )
    // Focus can move to another pane between pointer down and selection.
    launchAgentTabShortcut(worktreeId, { ...resolved, groupId }, () => {
      const latest = useAppStore.getState()
      return (
        latest.activeWorktreeId === worktreeId &&
        getDetectionTargetIdentityForWorktree(latest, worktreeId) === detectionTarget &&
        groupStillEmpty(worktreeId, groupId)
      )
    })
  }

  return (
    <CommandItem value="default-agent" selection="palette" onSelect={launchDefault}>
      {defaultAgent ? <AgentIcon agent={defaultAgent} size={16} /> : <Bot />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <DropdownMenu open={pickerOpen} onOpenChange={onPickerOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t('components.tabGroup.splitPaneLanding.chooseAgent', 'Choose agent')}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-foreground/10 data-[state=open]:text-foreground"
            // Why: the row's own click launches the default agent; the chevron only opens the list.
            onClick={(event) => event.stopPropagation()}
          >
            <ChevronDown className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        {pickerMounted ? (
          <DropdownMenuContent
            align="end"
            sideOffset={6}
            className="w-64"
            // Why: the portaled menu still bubbles through React to the row, whose click launches the default.
            onClick={(event) => event.stopPropagation()}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              onPickerClosed()
            }}
          >
            <Suspense fallback={null}>
              <QuickLaunchAgentMenuItems
                worktreeId={worktreeId}
                groupId={groupId}
                onFocusTerminal={focusTerminalTabSurface}
              />
              <DropdownMenuLateItemsFocus />
            </Suspense>
          </DropdownMenuContent>
        ) : null}
      </DropdownMenu>
      <LandingItemShortcut label={shortcut} />
    </CommandItem>
  )
}

/** Every launchable agent matching the query, from the same rows as the + menu. */
export function LandingAgentResults({
  worktreeId,
  groupId,
  query,
  filesLoading,
  hasFileRows,
  onResultsChange
}: {
  worktreeId: string
  groupId: string
  query: string
  filesLoading: boolean
  hasFileRows: boolean
  onResultsChange: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const detectionTarget = useAgentDetectionTargetForWorktree(worktreeId)
  const model = useNewTabAgentMenuRows(worktreeId, true, detectionTarget)
  // An offline host is not asked again, so the menu rows would stay loading.
  // A detecting flag is false only after a check ended; an SSH disconnect removes it.
  const inventoryFailed = useAppStoreFields(
    [
      'remoteDetectedAgentIds',
      'isDetectingRemoteAgents',
      'sshConnectionStates',
      'runtimeDetectedAgentIds',
      'isDetectingRuntimeAgents',
      'isRefreshingRuntimeAgents'
    ],
    (state) => {
      if (detectionTarget?.kind === 'ssh') {
        const id = detectionTarget.connectionId
        return (
          !state.remoteDetectedAgentIds[id] &&
          (state.isDetectingRemoteAgents[id] === false ||
            canConnectSshStatus(state.sshConnectionStates.get(id)?.status))
        )
      }
      if (detectionTarget?.kind === 'runtime') {
        const { environmentId, worktreeId: hostWorktreeId } = detectionTarget
        const key = getRuntimeAgentInventoryKey(environmentId, hostWorktreeId)
        return (
          !state.runtimeDetectedAgentIds[key] &&
          state.isDetectingRuntimeAgents[key] === false &&
          !state.isRefreshingRuntimeAgents[key]
        )
      }
      return false
    }
  )
  const runLaunch = useTabAgentMenuLaunch({
    worktreeId,
    groupId,
    onFocusTerminal: focusTerminalTabSurface
  })
  const catalog = getAgentCatalog()
  const matches =
    model.state === 'settled'
      ? model.rows.filter((row) => {
          if (row.kind === 'chat-unavailable') {
            return false
          }
          const entry = catalog.find((candidate) => candidate.id === row.agent)
          return [rowLabel(row, t), ...(entry?.searchAliases ?? [])].some((candidate) =>
            landingQueryMatches(candidate, query)
          )
        })
      : []
  useLandingResultsChange(matches.map(rowId), onResultsChange)
  const loading = filesLoading || (model.state === 'loading' && !inventoryFailed)
  const empty = matches.length === 0 && !hasFileRows
  // Why: a remote listing loads again on every key; keep the last answer or "No matches" would blink.
  const [lastEmpty, setLastEmpty] = useState(false)
  if (!loading && lastEmpty !== empty) {
    setLastEmpty(empty)
  }
  if (matches.length === 0) {
    return loading && !lastEmpty ? null : (
      <CommandEmpty>
        {t('components.tabGroup.splitPaneLanding.noMatches', 'No matches')}
      </CommandEmpty>
    )
  }
  return (
    <CommandGroup heading={t('components.tabGroup.splitPaneLanding.agents', 'Agents')}>
      {matches.map((row) => (
        <CommandItem
          key={rowId(row)}
          value={`agent:${rowId(row)}`}
          selection="palette"
          onSelect={() => runLaunch(row)}
        >
          <AgentIcon agent={row.agent} icon={row.icon} size={16} />
          <span className="min-w-0 flex-1 truncate">{rowLabel(row, t)}</span>
          {rowStatusLabel(row, t) ? (
            <span className="text-xs text-muted-foreground">{rowStatusLabel(row, t)}</span>
          ) : null}
        </CommandItem>
      ))}
    </CommandGroup>
  )
}

function groupStillEmpty(worktreeId: string, groupId: string): boolean {
  const group = (useAppStore.getState().groupsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === groupId
  )
  return group !== undefined && group.tabOrder.length === 0
}
