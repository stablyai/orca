import { terminalPendingLabel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { memo, useId, type Dispatch, type SetStateAction } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
  useDropdownMenuClose
} from '@/components/ui/dropdown-menu'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { AgentDefaultContextMenu } from './agent-combobox-items'
import { AgentLaunchSetupButton, type AgentPickerSetupIdentity } from './AgentLaunchSetupButton'
import { applyAgentPickerEdit } from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'
import {
  agentMenuRowTooOld,
  agentPickerSurfaceReady,
  type NewTabAgentMenuRow
} from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { projectAccountSaveKey } from './ProjectAccountRow'

function pickerLaunchRow(entry: AgentPickerEntry, surface: AgentPickerSurface): NewTabAgentMenuRow {
  const executionHostId = entry.rows[0]?.executionHostId
  return surface === 'chat'
    ? { agent: entry.agent, kind: 'chat', executionHostId }
    : { agent: entry.agent, kind: 'cli', executionHostId }
}

export type AgentPickerMenuLaunch = (
  row: NewTabAgentMenuRow,
  draft?: AgentPickerDraft,
  entry?: AgentPickerEntry
) => boolean | void | Promise<boolean>

export type AgentPickerActiveSetup = {
  id: string
  agent: AgentPickerEntry['agent']
  preset?: AgentPickerSetupIdentity
  label: string
}

// Why: catalog and seed reads land one agent at a time after the menu opens; only that row re-renders.
export const AgentPickerMenuRow = memo(function AgentPickerMenuRow({
  entry,
  draftScope,
  draftId,
  initialModel,
  initialEffort,
  openSetup,
  onSetupOpenChange,
  returnFocus,
  label = entry.label,
  searchDefault,
  searchExcluded,
  source,
  selected,
  mode,
  setupDisabled,
  disabled,
  terminalBlocked,
  runLaunch: runPickedLaunch,
  shortcut,
  onSelectAgent,
  isDefault = false,
  onSetDefault
}: {
  entry: AgentPickerEntry
  draftScope?: object
  draftId?: string
  initialModel?: string
  initialEffort?: string
  openSetup: string | null
  returnFocus?: () => void
  onSetupOpenChange: Dispatch<SetStateAction<AgentPickerActiveSetup | null>>
  label?: string
  /** The row Enter in the search field would pick. */
  searchDefault?: boolean
  /** Outside the query, listed only to anchor its open setup; Enter in the search skips it. */
  searchExcluded?: boolean
  source?: AgentPickerDraft
  selected?: AgentPickerDraft
  mode?: 'launch' | 'select'
  setupDisabled?: boolean
  disabled?: boolean
  terminalBlocked?: boolean
  runLaunch: AgentPickerMenuLaunch
  shortcut?: string
  onSelectAgent?: (agent: AgentPickerEntry['agent']) => void
  isDefault?: boolean
  /** Base agent rows only; setup rows are presets, not default-agent choices. */
  onSetDefault?: (agent: AgentPickerEntry['agent']) => void
}) {
  const t = useTranslate()
  useUiLanguageRevision()
  const setupId = useId()
  const preset = initialModel ? { model: initialModel, effort: initialEffort } : undefined
  const initial = preset
    ? applyAgentPickerEdit(entry, selected ?? source ?? agentPickerDraft(entry), {
        kind: 'choice',
        patch: {
          model: preset.model,
          ...(preset.effort ? { options: { effort: preset.effort } } : {})
        }
      })
    : undefined
  const closeMenu = useDropdownMenuClose()
  // An account pick still saving holds every launch, so the host never starts on the stored one.
  const accountSaving =
    useAppStoreEntry('projectAccountPinSaves', projectAccountSaveKey(entry)) === 'saving'
  const runLaunch: AgentPickerMenuLaunch = (...args) => !accountSaving && runPickedLaunch(...args)
  const surface =
    initial?.surface ?? (mode === 'select' ? selected?.surface : undefined) ?? entry.defaultSurface
  const launchBlocked = mode !== 'select' && terminalBlocked && surface === 'terminal'
  const reasonId = useId()
  const unavailable = entry.rows.find((row) => row.kind === 'chat-unavailable')
  const setDefault =
    onSetDefault && entry.surfaces.length ? () => onSetDefault(entry.agent) : undefined
  // Why: a launch chord never opens a chat that installs the agent first, so it can't sit beside that row.
  const shortcutFor = (shown: AgentPickerSurface): string | undefined =>
    shortcut && agentPickerSurfaceReady(entry, shown) ? shortcut : undefined
  if (setupDisabled) {
    const shownSurface = selected?.surface ?? entry.defaultSurface
    const shownShortcut = shortcutFor(shownSurface)
    return (
      <AgentDefaultContextMenu isDefault={isDefault} onSetDefault={setDefault}>
        <DropdownMenuItem
          className="min-h-9"
          disabled={disabled || launchBlocked || !entry.surfaces.length}
          data-search-default={searchDefault || undefined}
          aria-description={launchBlocked ? terminalPendingLabel(t) : undefined}
          onSelect={(event) => {
            onSelectAgent?.(entry.agent)
            if (
              runLaunch(pickerLaunchRow(entry, selected?.surface ?? entry.defaultSurface)) === false
            ) {
              event.preventDefault()
            }
          }}
        >
          <AgentIcon agent={entry.agent} size={14} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{label}</span>
            {entry.description ? (
              <span className="truncate text-xs text-muted-foreground">{entry.description}</span>
            ) : null}
          </span>
          {entry.rows.some(agentMenuRowTooOld) ? (
            <span className="text-xs text-muted-foreground">
              {chatUnavailableLabel('too-old', t)}
            </span>
          ) : shownSurface === 'chat' && entrySetupLabel(entry) ? (
            <span className="text-xs text-muted-foreground">{entrySetupLabel(entry)}</span>
          ) : null}
          {shownShortcut ? <DropdownMenuShortcut>{shownShortcut}</DropdownMenuShortcut> : null}
        </DropdownMenuItem>
      </AgentDefaultContextMenu>
    )
  }
  const anchorShortcut = shortcutFor(surface)
  return (
    <AgentLaunchSetupButton
      draftScope={draftScope}
      draftId={draftId}
      preset={preset}
      entry={entry}
      initial={source}
      seed={initial ?? source}
      terminalBlocked={terminalBlocked}
      open={openSetup === setupId}
      returnFocus={returnFocus}
      disabled={disabled || setupDisabled || !entry.surfaces.length}
      onOpenChange={(next) => {
        onSetupOpenChange((current) =>
          next
            ? { id: setupId, agent: entry.agent, preset, label }
            : current?.id === setupId
              ? null
              : current
        )
        if (next && openSetup !== setupId) {
          onSelectAgent?.(entry.agent)
        }
      }}
      onUse={(draft) => {
        const result = runLaunch(pickerLaunchRow(entry, draft.surface), draft, entry)
        if (result !== false) {
          closeMenu()
        }
        return result
      }}
      renderAnchor={(trigger) => (
        <div
          data-agent-launch-row
          data-search-default={searchDefault || undefined}
          data-search-excluded={searchExcluded || undefined}
          onClick={(event) => {
            event.preventDefault()
            if (disabled || launchBlocked || !entry.surfaces.length) {
              return
            }
            const draft = initial
            const surface = draft?.surface ?? entry.defaultSurface
            const row = draft
              ? pickerLaunchRow(entry, surface)
              : (entry.rows.find((row) =>
                  surface === 'chat'
                    ? row.kind === 'chat'
                    : row.kind === 'terminal' || row.kind === 'cli'
                ) ?? pickerLaunchRow(entry, surface))
            const result = draft ? runLaunch(row, draft, entry) : runLaunch(row, undefined)
            if (result !== false) {
              closeMenu()
            }
          }}
          onKeyDown={(event) => {
            if (
              event.target === event.currentTarget &&
              (event.key === 'Enter' || event.key === ' ')
            ) {
              event.preventDefault()
              event.currentTarget.click()
            }
          }}
        >
          {/* Why: the anchor is a Radix sub-trigger's asChild child, so the context menu wraps the label instead. */}
          <AgentDefaultContextMenu isDefault={isDefault} onSetDefault={setDefault}>
            <Button
              type="button"
              variant="menu-launch"
              size="menu-launch"
              aria-disabled={launchBlocked || undefined}
              aria-describedby={launchBlocked ? reasonId : undefined}
            >
              <AgentIcon agent={entry.agent} size={14} />
              <span className="min-w-0 flex-1 truncate text-left">{label}</span>
              {anchorShortcut ? (
                <DropdownMenuShortcut>{anchorShortcut}</DropdownMenuShortcut>
              ) : null}
              {launchBlocked ? (
                <span
                  id={reasonId}
                  className="min-w-0 shrink truncate text-xs text-muted-foreground"
                >
                  {terminalPendingLabel()}
                </span>
              ) : unavailable?.kind === 'chat-unavailable' && !entry.surfaces.includes('chat') ? (
                <span className="text-xs text-muted-foreground">
                  {chatUnavailableLabel(unavailable.reason)}
                </span>
              ) : surface === 'chat' && entrySetupLabel(entry) ? (
                <span className="text-xs text-muted-foreground">{entrySetupLabel(entry)}</span>
              ) : null}
            </Button>
          </AgentDefaultContextMenu>
          {trigger}
        </div>
      )}
    />
  )
})
