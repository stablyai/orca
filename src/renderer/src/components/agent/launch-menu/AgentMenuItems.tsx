import { terminalPendingReason } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { SubscribedAgentLaunchPickerMenu } from '@/components/agent/AgentLaunchPickerMenu'
import { AgentInstallOffers } from '@/components/agent/AgentInstallOffers'
import {
  isAgentMenuZeroReady,
  listAgentMenuRows
} from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import React, { useRef, useState } from 'react'
import { TabAgentSurfaceChoiceRow } from './TabAgentSurfaceChoiceRow'
import { OpenAgentSettingsMenuItem } from './OpenAgentSettingsMenuItem'
import { Terminal } from 'lucide-react'
import { CustomTerminalMenuDropdownItems } from './CustomTerminalMenuDropdownItems'
import {
  matchesCustomTerminalAgentMenuOption,
  useCustomTerminalAgentMenuOptions,
  type CustomTerminalAgentMenuOption
} from '@/lib/agent-session/launch/custom-terminal/custom-terminal-agent-menu'
import { launchCustomTerminalAgentInTab } from '@/lib/agent-session/launch/custom-terminal/launch-custom-terminal-agent'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useAgentMenuShortcutLabels } from './agent-menu-shortcut-labels'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  agentMenuRowReady,
  type NewTabAgentMenuRow
} from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import {
  createAgentPickerInventorySource,
  type AgentPickerInventorySource
} from '../agent-picker-inventory-source'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { AgentMenuLoadingRows } from './AgentMenuLoadingRows'
import { useNewTabAgentMenuRows } from './use-new-tab-agent-menu-rows'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import {
  chatUnavailableLabel,
  rowStatusLabel,
  rowTitle,
  rowLabel,
  rowId
} from './agent-menu-row-presentation'
import {
  getCatalogEntry,
  useTabAgentMenuLaunch,
  type QuickLaunchAgentMenuItemsProps
} from './use-tab-agent-menu-launch'

export { useTabAgentMenuLaunch, type QuickLaunchAgentMenuItemsProps }
export { AgentMenuLoadingRows }

const EMPTY_CUSTOM_TERMINAL_OPTIONS: readonly CustomTerminalAgentMenuOption[] = []

function QuickLaunchAgentMenuItemsInner(props: QuickLaunchAgentMenuItemsProps): React.JSX.Element {
  useUiLanguageRevision()
  const detectionTarget = useAgentDetectionTargetForWorktree(props.worktreeId)
  const model = useNewTabAgentMenuRows(props.worktreeId, true, detectionTarget)
  const runLaunch = useTabAgentMenuLaunch(props)
  const customOptions = useCustomTerminalAgentMenuOptions(props.worktreeId, true)
  return (
    <ProjectedAgentMenuItems
      {...props}
      model={model}
      runLaunch={runLaunch}
      worktreeId={props.worktreeId}
      customTerminalAgents={customOptions}
    />
  )
}

export function ProjectedAgentMenuItems({
  disabled = false,
  prompt,
  model: latestModel,
  runLaunch,
  pickerInventory: latestInventory,
  onSelectPickerAgent,
  hidePickerSearch,
  worktreeId,
  groupId,
  customTerminalAgents = EMPTY_CUSTOM_TERMINAL_OPTIONS
}: {
  disabled?: boolean
  prompt?: string
  model: NewTabAgentMenuModel
  runLaunch: React.ComponentProps<typeof SubscribedAgentLaunchPickerMenu>['runLaunch']
  pickerInventory?: AgentPickerInventorySource
  onSelectPickerAgent?: (agent: AgentPickerEntry['agent']) => void
  hidePickerSearch?: boolean
  worktreeId?: string
  groupId?: string
  customTerminalAgents?: readonly CustomTerminalAgentMenuOption[]
}): React.JSX.Element {
  const t = useTranslate()
  // Agents that become listable push "Agent settings…" down: not while the pointer is on it.
  const [held, setHeld] = useState<{
    model: NewTabAgentMenuModel
    pickerInventory: AgentPickerInventorySource | undefined
  } | null>(null)
  const { model, pickerInventory } = held ?? {
    model: latestModel,
    pickerInventory: latestInventory
  }
  const release = (): void => setHeld(null)
  const releaseTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const shortcutLabels = useAgentMenuShortcutLabels(prompt === undefined ? model : undefined)
  if (model.state === 'loading') {
    // Why: rows fill in once when every answer is known, instead of reshuffling under the pointer.
    return (
      <>
        <AgentMenuLoadingRows count={model.placeholderCount} variant="launch" />
        <OpenAgentSettingsMenuItem />
      </>
    )
  }
  const {
    rows,
    detection: {
      detectedIds,
      detectionFailed,
      needsServerUpdate,
      hostUnavailableReason,
      hostChecking
    }
  } = model
  const detectionError = needsServerUpdate || (detectedIds === null && detectionFailed)
  const terminalLaunchDisabled = Boolean(disabled || model.terminalPending)
  const launchCustom = (option: CustomTerminalAgentMenuOption): void => {
    if (!worktreeId || terminalLaunchDisabled) {
      return
    }
    void launchCustomTerminalAgentInTab({
      worktreeId,
      customAgentId: option.id,
      ...(groupId ? { groupId } : {}),
      ...(prompt?.trim() ? { prompt } : {}),
      presentation: 'focused'
    })
  }
  const zeroReady = isAgentMenuZeroReady(model)
  const hold = (): void => {
    if (!held && hostUnavailableReason) {
      const entries = latestInventory?.getSnapshot()
      setHeld({ model, pickerInventory: entries && createAgentPickerInventorySource(entries) })
    }
  }
  return (
    <>
      {detectionError || (!zeroReady && rows.length === 0) ? (
        <DropdownMenuItem variant="launch" disabled>
          <span className="font-normal text-muted-foreground">
            {needsServerUpdate
              ? t(
                  'auto.components.tab.bar.QuickLaunchButton.terminalListNeedsServerUpdate',
                  'Update Orca on this server to list terminal agents'
                )
              : detectionFailed && hostChecking
                ? t('auto.components.tab.bar.QuickLaunchButton.hostChecking', 'Checking this host…')
                : detectionFailed
                  ? (hostUnavailableReason ??
                    t(
                      'auto.components.tab.bar.QuickLaunchButton.terminalListFailed',
                      'Couldn’t list terminal agents for this workspace'
                    ))
                  : detectedIds && detectedIds.length > 0
                    ? t('auto.components.tab.bar.QuickLaunchButton.8dea9b5cdf', 'No enabled agents')
                    : t(
                        'auto.components.tab.bar.QuickLaunchButton.e518f544b1',
                        'No agents detected'
                      )}
          </span>
        </DropdownMenuItem>
      ) : null}
      {detectionError && rows.length === 0 ? null : pickerInventory ? (
        <SubscribedAgentLaunchPickerMenu
          shortcutLabels={shortcutLabels}
          model={model}
          disabled={disabled}
          inventory={pickerInventory}
          runLaunch={runLaunch}
          onSelectAgent={onSelectPickerAgent}
          hideSearch={hidePickerSearch}
          {...(customTerminalAgents.length
            ? {
                choices: customTerminalAgents.map((option) => ({
                  id: option.id,
                  label: option.label,
                  searchDetail: option.command,
                  icon: <Terminal className="size-4 shrink-0 text-muted-foreground" />,
                  matches: (query: string) => matchesCustomTerminalAgentMenuOption(option, query),
                  onSelect: (event?: Event) => {
                    if (terminalLaunchDisabled) {
                      event?.preventDefault()
                      return
                    }
                    launchCustom(option)
                  }
                }))
              }
            : {})}
        />
      ) : zeroReady ? (
        <AgentInstallOffers
          model={model}
          disabled={disabled}
          runLaunch={runLaunch}
          hideAgentSettings
        />
      ) : (
        listAgentMenuRows(rows).map((row, index, listedRows) => {
          const { agent } = row
          const label = getCatalogEntry(agent)?.label ?? agent
          // Chat rows come first; the rows that open a terminal start their own group.
          const startsCliGroup =
            row.kind === 'cli' && index > 0 && listedRows[index - 1]?.kind !== 'cli'
          if (row.kind === 'chat-unavailable') {
            return (
              <DropdownMenuItem key={rowId(row)} variant="launch" disabled>
                <AgentIcon agent={agent} size={14} />
                <span className="flex-1">{label}</span>
                <span className="font-normal text-muted-foreground">
                  {chatUnavailableLabel(row.reason, t)}
                </span>
              </DropdownMenuItem>
            )
          }
          const shortcutLabel =
            agentMenuRowReady(row) && isTuiAgent(agent) ? shortcutLabels?.get(agent) : undefined
          const pendingReason = terminalPendingReason(model.terminalPending, row, t)
          const rowContent = (
            <>
              <AgentIcon agent={agent} size={14} />
              <span className="min-w-0 flex-1 truncate">{rowLabel(row, t)}</span>
              {pendingReason ? (
                <span className="min-w-0 shrink truncate text-xs text-muted-foreground">
                  {pendingReason}
                </span>
              ) : rowStatusLabel(row, t) ? (
                <span className="text-xs text-muted-foreground">{rowStatusLabel(row, t)}</span>
              ) : null}
              {shortcutLabel ? <DropdownMenuShortcut>{shortcutLabel}</DropdownMenuShortcut> : null}
            </>
          )
          const other = otherSurfaceRow(row, detectedIds)
          return (
            <React.Fragment key={rowId(row)}>
              {startsCliGroup ? <DropdownMenuSeparator /> : null}
              {other ? (
                <TabAgentSurfaceChoiceRow
                  row={row}
                  other={other}
                  label={label}
                  terminalPending={model.terminalPending}
                  disabled={disabled}
                  runLaunch={runLaunch}
                >
                  {rowContent}
                </TabAgentSurfaceChoiceRow>
              ) : (
                <DropdownMenuItem
                  variant="launch"
                  disabled={disabled || !!pendingReason}
                  aria-description={pendingReason}
                  onSelect={(event) => {
                    if (runLaunch(row) === false) {
                      event.preventDefault()
                    }
                  }}
                  title={rowTitle(row, label, t)}
                >
                  {rowContent}
                </DropdownMenuItem>
              )}
            </React.Fragment>
          )
        })
      )}
      {!pickerInventory || (detectionError && rows.length === 0) ? (
        <CustomTerminalMenuDropdownItems
          options={customTerminalAgents}
          disabled={terminalLaunchDisabled}
          onLaunch={launchCustom}
        />
      ) : null}
      <div
        // A mouse the menu opened under sends enter without focus, so blur could not release it.
        onPointerEnter={(event) => {
          clearTimeout(releaseTimer.current)
          if (event.pointerType !== 'mouse') {
            hold()
          }
        }}
        onPointerMove={hold}
        // A tap sends leave before its click, which must still land here.
        onPointerLeave={(event) =>
          event.pointerType === 'mouse'
            ? release()
            : void (releaseTimer.current = setTimeout(release, 300))
        }
        onBlur={release}
      >
        <OpenAgentSettingsMenuItem />
      </div>
    </>
  )
}

/** The same agent on the other surface: a chat's detected CLI, or a CLI-set agent's chat. */
function otherSurfaceRow(
  row: Exclude<NewTabAgentMenuRow, { kind: 'chat-unavailable' }>,
  detectedIds: readonly TuiAgent[] | null
): NewTabAgentMenuRow | null {
  const { agent, executionHostId } = row
  if (row.kind === 'chat') {
    return isTuiAgent(agent) && detectedIds?.includes(agent)
      ? { kind: 'cli', agent, executionHostId }
      : null
  }
  return row.kind === 'cli' && row.chat ? { kind: 'chat', agent, executionHostId } : null
}

export const QuickLaunchAgentMenuItems = React.memo(QuickLaunchAgentMenuItemsInner)
