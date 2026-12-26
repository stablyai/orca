import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { useTranslate } from '@/i18n/use-translate'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import type { SubscribedAgentLaunchPickerMenu } from '@/components/agent/AgentLaunchPickerMenu'
import {
  normalizeAgentCopies,
  type AgentCopy
} from '../../../../../shared/agent-launch/catalog/agent-copies'
import { isTuiAgentEnabled } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { NewTabAgentMenuRow } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { terminalPendingReason } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { rowId, rowLabel, rowTitle } from './agent-menu-row-presentation'
import { TabAgentSurfaceChoiceRow } from './TabAgentSurfaceChoiceRow'
import { agentCopyMenuRows } from '../../../../../shared/agent-launch/picker/agent-copy-menu-rows'
import type { NativeChatDefaultSettings } from '../../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  withAgentPickerCopyEntries,
  type AgentPickerCopySettings
} from '../../../../../shared/agent-launch/picker/agent-picker-copy-entries'

/** Saved agent copies of the agents listed here, each offered on the surfaces its agent is. */
export function AgentCopyMenuItems({
  rows,
  detectedIds,
  disabled,
  terminalPending,
  runLaunch,
  menuHostId
}: {
  rows: readonly NewTabAgentMenuRow[]
  detectedIds: readonly TuiAgent[] | null
  disabled: boolean
  terminalPending: boolean | undefined
  runLaunch: React.ComponentProps<typeof SubscribedAgentLaunchPickerMenu>['runLaunch']
  /** The host this menu launches on; another host's menu lists no copies. */
  menuHostId?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const copyRows = agentCopyMenuRows(
    rows,
    useAgentCopiesForMenu(),
    detectedIds,
    useAgentCopyMenuChatSettings(),
    menuHostId
  )
  if (copyRows.length === 0) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      {copyRows.map((row) => {
        const label = rowLabel(row, t)
        const pendingReason = terminalPendingReason(terminalPending, row, t)
        const content = (
          <>
            <AgentIcon agent={row.agent} size={14} />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {pendingReason ? (
              <span className="min-w-0 shrink truncate text-xs text-muted-foreground">
                {pendingReason}
              </span>
            ) : null}
          </>
        )
        // A CLI-set copy whose agent also chats offers that chat beside its terminal, as its agent does.
        if (row.kind === 'cli' && row.chat) {
          const { executionHostId } = row
          return (
            <TabAgentSurfaceChoiceRow
              key={rowId(row)}
              row={row}
              other={{ kind: 'chat', agent: row.agent, executionHostId, copy: row.copy }}
              label={row.copy?.name ?? label}
              terminalPending={terminalPending}
              disabled={disabled}
              runLaunch={runLaunch}
            >
              {content}
            </TabAgentSurfaceChoiceRow>
          )
        }
        return (
          <DropdownMenuItem
            key={rowId(row)}
            variant="launch"
            disabled={disabled || !!pendingReason}
            aria-description={pendingReason}
            onSelect={(event) => {
              if (runLaunch(row) === false) {
                event.preventDefault()
              }
            }}
            title={rowTitle(row, row.copy?.name ?? label, t)}
          >
            {content}
          </DropdownMenuItem>
        )
      })}
    </>
  )
}

/** The Chat | CLI settings a copy's menu rows follow, read field by field so the menu re-renders
 *  only when they change. */
export function useAgentCopyMenuChatSettings(): NativeChatDefaultSettings {
  const agentDefaultSurface = useAppStoreKey(
    'settings',
    (settings) => settings?.agentDefaultSurface
  )
  const nativeChatProviders = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatProviders
  )
  return { agentDefaultSurface, nativeChatProviders }
}

/** This desktop's saved copies that are turned on, as their agent is. */
export function useAgentCopiesForMenu(): AgentCopy[] {
  const savedCopies = useAppStoreKey('settings', (settings) => settings?.agentCopies)
  const disabledAgents = useAppStoreKey('settings', (settings) => settings?.disabledTuiAgents)
  return normalizeAgentCopies(savedCopies).filter(
    (copy) => !copy.disabled && isTuiAgentEnabled(copy.agent, disabledAgents)
  )
}

/** Picker entries with each saved copy listed after its base agent, as its own submenu row. */
export function useAgentPickerEntriesWithCopies(
  entries: AgentPickerEntry[],
  detectedIds: readonly TuiAgent[] | null
): AgentPickerEntry[] {
  const copies = useAgentCopiesForMenu()
  const settings: AgentPickerCopySettings = useAppStoreKey(
    'settings',
    useShallow((s) => ({
      agentCopies: s?.agentCopies,
      agentCmdOverrides: s?.agentCmdOverrides,
      agentDefaultArgs: s?.agentDefaultArgs,
      agentDefaultEnv: s?.agentDefaultEnv,
      agentLaunchChoices: s?.agentLaunchChoices,
      agentPermissionDefault: s?.agentPermissionDefault,
      agentPermissionOverrides: s?.agentPermissionOverrides,
      agentDefaultSurface: s?.agentDefaultSurface,
      nativeChatProviders: s?.nativeChatProviders,
      nativeChatSessionOptions: s?.nativeChatSessionOptions,
      nativeChatPermissionMode: s?.nativeChatPermissionMode
    }))
  )
  return withAgentPickerCopyEntries(entries, copies, detectedIds, settings)
}
