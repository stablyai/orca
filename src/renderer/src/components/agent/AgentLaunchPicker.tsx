import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { shallow } from '@/store/shallow'
import { sameAgentLaunchPickerModel } from './launch-menu/new-tab-agent-menu-model'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Terminal } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import { AgentMenuLoadingRows } from './launch-menu/AgentMenuItems'
import { rowLabel } from './launch-menu/agent-menu-row-presentation'
import type { NewTabAgentMenuModel } from './launch-menu/new-tab-agent-menu-model'
import { useAgentPickerDraftScope } from './AgentLaunchSetupButton'
import { AgentLaunchPickerMenu } from './AgentLaunchPickerMenu'
import { AgentLaunchPickerDropdown } from './AgentLaunchPickerDropdown'
import type { AgentPickerRailVariant } from './AgentPickerAgentRail'
import { AgentInstallOffers } from './AgentInstallOffers'
import { isAgentMenuZeroReady } from '../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { AgentLaunchPickerTrigger, agentSurfaceName } from './AgentLaunchPickerTriggerLabel'
import { AgentLaunchDefaultsFields } from './AgentLaunchDefaultsFields'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import { agentPickerBlankTerminalMatches } from '@/lib/agent-catalog/agent-picker-search'
import {
  agentLaunchSetupSummary,
  rememberPickedAgentModel,
  usePickedAgentModel
} from './agent-launch-setup-state'
import { useAgentLaunchPickerInventory } from './use-agent-launch-picker-inventory'
import {
  readAgentLaunchPickerPlacement,
  type AgentLaunchPickerPlacement
} from './agent-launch-picker-placement'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

export { launchModelLabel } from './agent-launch-model-label'

const AGENT_LAUNCH_PICKER_SIDE_OFFSET = 4
const AGENT_LAUNCH_PICKER_COLLISION_PADDING = 8
const PLACEMENT_GAP = AGENT_LAUNCH_PICKER_SIDE_OFFSET + AGENT_LAUNCH_PICKER_COLLISION_PADDING

const portalOrInline = (node: ReactNode, container: HTMLElement | null | undefined) =>
  container ? createPortal(node, container) : container === undefined ? node : null

/** A form's agent field. Forms own selection; the dropdown shares its setup card with the new-tab menu. */
export const AgentLaunchPicker = memo(
  function AgentLaunchPicker({
    model,
    entries: suppliedEntries,
    getPendingEntries,
    allowedInstallAgent,
    triggerLabel,
    triggerDetail,
    triggerIcon,
    defaultModelLabel,
    inline,
    draftScope,
    worktreeId,
    value,
    draftForEntry,
    agent,
    disabled,
    setupDisabled: disableSetup,
    selectAgentOnTab,
    variant,
    portalContainer,
    emptyLabel,
    cli,
    choices,
    onSelectBlankTerminal,
    onTriggerEnter,
    onOpenChange,
    onCatalogOpen,
    defaultAgent,
    onSetDefault,
    launchDefaults,
    launchDefaultsContainer,
    onPick
  }: {
    model: NewTabAgentMenuModel
    entries?: AgentPickerEntry[]
    /** Agent-only picks while the host resolves launch options. */
    getPendingEntries?: () => AgentPickerEntry[]
    allowedInstallAgent?: AgentPickerEntry['agent']
    triggerLabel?: string
    /** Muted after triggerLabel, as the launch summary follows an agent's name. */
    triggerDetail?: string
    /** In place of the agent's icon, with triggerLabel, for a choice that names no agent: the
     *  label reads muted, as a placeholder. */
    triggerIcon?: ReactNode
    /** Model already resolved by the owning settings page, for the trigger summary only. */
    defaultModelLabel?: string
    inline?: boolean
    draftScope?: object
    worktreeId?: string
    value?: AgentPickerDraft
    draftForEntry?: (entry: AgentPickerEntry) => AgentPickerDraft
    agent: AgentPickerEntry['agent'] | null
    disabled?: boolean
    /** Agents only: no models, effort or Open as. */
    setupDisabled?: boolean
    /** Apply agent tabs directly and omit the launch surface footer. */
    selectAgentOnTab?: boolean
    variant?: AgentPickerRailVariant
    portalContainer?: HTMLElement | null
    emptyLabel?: string
    /** True when this launch is the terminal, so the closed field says "(CLI)". */
    cli?: boolean
    /** Non-agent choices, shown as full-width rows under the agents (`leading`: over them) and
     *  listed by search. */
    choices?: readonly AgentPickerChoice[]
    onSelectBlankTerminal?: () => void
    onTriggerEnter?: () => void
    onOpenChange?: (open: boolean) => void
    /** Supplied entries own their catalogs; this says which agent's menu the user is viewing. */
    onCatalogOpen?: (agent: AgentPickerEntry['agent']) => void
    /** The saved default; with onSetDefault, right-clicking the selected field or an agent offers "Set as default". */
    defaultAgent?: AgentPickerEntry['agent'] | 'blank' | null
    onSetDefault?: (agent: AgentPickerEntry['agent'] | 'blank') => void
    /** Settings forms: the picked agent's Permissions and Arguments, as fields under the picker. */
    launchDefaults?: boolean
    /** Renders those fields here instead, e.g. full width under a narrow picker column. */
    launchDefaultsContainer?: HTMLElement | null
    onPick: (
      agent: AgentPickerEntry['agent'],
      draft?: AgentPickerDraft,
      entry?: AgentPickerEntry,
      surface?: AgentPickerDraft['surface'],
      /** The user chose the draft's permission, even one it already showed. */
      permissionPicked?: boolean
    ) => void
  }) {
    const t = useTranslate()
    const isSwitcher = variant === 'switcher'
    const languageRevision = useUiLanguageRevision()
    const ownDraftScope = useAgentPickerDraftScope()
    const trigger = useRef<HTMLButtonElement>(null)
    const searchInput = useRef<HTMLInputElement>(null)
    const popupFocusReady = useRef(false)
    const setSearchInput = useCallback((input: HTMLInputElement | null) => {
      searchInput.current = input
      if (popupFocusReady.current) {
        input?.focus({ preventScroll: true })
      }
    }, [])
    // Keep the same search input mounted through discovery, even when no agents are installed.
    const [menu, setMenu] = useState<'closed' | 'pending' | 'open'>('closed')
    const open = menu !== 'closed'
    const setupDisabled = disableSetup || menu === 'pending'
    const pendingEntries = useMemo(
      () => (open ? getPendingEntries?.() : undefined),
      [open, getPendingEntries]
    )
    const leading = choices?.filter((choice) => choice.leading).length ?? 0
    // Why: typing on the closed trigger opens the menu with that key already in the search field.
    const [initialQuery, setInitialQuery] = useState('')
    const [placement, setPlacement] = useState<AgentLaunchPickerPlacement>()
    const setOpen = useCallback(
      (next: boolean) => {
        if (!next) {
          popupFocusReady.current = false
          setInitialQuery('')
        } else if (trigger.current) {
          setPlacement(
            readAgentLaunchPickerPlacement(trigger.current, PLACEMENT_GAP, inline, leading)
          )
        }
        setMenu(!next ? 'closed' : getPendingEntries ? 'pending' : 'open')
        onOpenChange?.(next)
      },
      [inline, onOpenChange, leading, getPendingEntries]
    )
    const [selected, setSelected] = useState<AgentPickerEntry['agent']>()
    const observedEntries = useAgentLaunchPickerInventory(
      worktreeId,
      model,
      (open || Boolean(launchDefaults)) && !setupDisabled && !suppliedEntries,
      selected ?? agent ?? undefined
    )
    const entries = suppliedEntries ?? observedEntries
    const ownsCatalog = suppliedEntries !== undefined
    const selectAgent = useCallback(
      (next: AgentPickerEntry['agent']) => {
        setSelected(next)
        if (ownsCatalog) {
          onCatalogOpen?.(next)
        }
      },
      [ownsCatalog, onCatalogOpen]
    )
    const runLaunch = useCallback<ComponentProps<typeof AgentLaunchPickerMenu>['runLaunch']>(
      (row, draft, entry) =>
        onPick(
          row.agent,
          draft,
          entry,
          // Re-selecting an agent preserves the form's surface; a new chat row chooses Chat.
          !draft && row.agent !== agent && row.kind === 'chat' ? 'chat' : undefined
        ),
      [onPick, agent]
    )
    const catalogAgent = open && suppliedEntries ? (agent ?? undefined) : undefined
    useEffect(() => {
      if (catalogAgent) {
        onCatalogOpen?.(catalogAgent)
      }
    }, [catalogAgent, onCatalogOpen])
    const pick = useCallback<typeof onPick>(
      (picked, next, from, surface, permissionPicked) => {
        if (next && from) {
          rememberPickedAgentModel(from, next)
        }
        onPick(picked, next, from, surface, permissionPicked)
      },
      [onPick]
    )
    const entry = entries.find((entry) => entry.agent === agent)
    const draft = entry
      ? ((value?.agent === entry.agent ? value : undefined) ??
        draftForEntry?.(entry) ??
        agentPickerDraft(entry))
      : undefined
    // Why keyed on the draft's content and UI language: forms re-derive an equal draft on every
    // render, the summary rebuilds the agent's model catalog, and its labels are translated.
    const summaryKey =
      entry && draft && !setupDisabled && triggerLabel === undefined
        ? JSON.stringify([languageRevision, draft])
        : null
    const pickedModel = usePickedAgentModel(
      entry?.agent,
      entry?.rows[0]?.executionHostId,
      draft?.choices.model
    )
    const summary = useMemo(() => {
      if (!entry || !summaryKey) {
        return ''
      }
      const [, parsed]: [unknown, AgentPickerDraft] = JSON.parse(summaryKey)
      return agentLaunchSetupSummary(entry, parsed, pickedModel, defaultModelLabel).join(' · ')
    }, [entry, summaryKey, pickedModel, defaultModelLabel])
    const surface =
      entry && !setupDisabled && !selectAgentOnTab && !entry.textGeneration
        ? cli
          ? 'terminal'
          : (draft?.surface ?? entry.defaultSurface)
        : cli
          ? 'terminal'
          : undefined
    const selectLabel = t('agentPicker.select', 'Select agent')
    // A form field shows the surface at its right edge, so the agent name stays plain.
    const surfaceAside = inline || triggerLabel !== undefined || !agent ? undefined : surface
    const agentLabel = agent
      ? surfaceAside
        ? (entry?.label ?? getAgentLabel(agent))
        : surface === 'terminal'
          ? rowLabel({ kind: 'cli', agent }, t)
          : surface === 'chat'
            ? `${entry?.label ?? getAgentLabel(agent)} ${t('agentPicker.chatTag', '(Chat)')}`
            : (entry?.label ?? getAgentLabel(agent))
      : (emptyLabel ?? selectLabel)
    const shownLabel = triggerLabel ?? agentLabel
    const triggerName =
      shownLabel === selectLabel
        ? selectLabel
        : `${selectLabel}, ${shownLabel}${surfaceAside ? `, ${agentSurfaceName(surfaceAside, t)}` : ''}`
    const close = useCallback(() => setOpen(false), [setOpen])
    const zeroReady = menu !== 'pending' && isAgentMenuZeroReady(model) && !initialQuery.trim()
    const settled = model.state === 'settled'
    const tabbed = settled && !setupDisabled && !zeroReady
    const blankTerminal: AgentPickerChoice | null = onSelectBlankTerminal
      ? {
          id: 'blank',
          label: t('auto.components.agent.AgentCombobox.986f946354', 'Blank Terminal'),
          icon: <Terminal className="size-4" />,
          matches: agentPickerBlankTerminalMatches,
          isDefault: defaultAgent === 'blank',
          onSetDefault: onSetDefault ? () => onSetDefault('blank') : undefined,
          onSelect: onSelectBlankTerminal
        }
      : null
    // A search result or rail tile does not close the menu as a menu item does.
    const closing = (choice: AgentPickerChoice): AgentPickerChoice => ({
      ...choice,
      onSelect: () => {
        choice.onSelect()
        setOpen(false)
      }
    })
    const defaultChoice =
      triggerLabel !== undefined ? null : (agent ?? (onSelectBlankTerminal ? 'blank' : null))
    return (
      <div className={inline ? 'min-w-0 max-w-full' : 'min-w-0 space-y-2'}>
        <DropdownMenu open={open} onOpenChange={setOpen} modal={!inline}>
          <AgentLaunchPickerTrigger
            triggerRef={trigger}
            inline={inline}
            triggerName={triggerName}
            disabled={disabled}
            open={open}
            settled={settled || !!getPendingEntries}
            icon={triggerIcon ?? (agent ? <AgentVariantIcon agent={agent} size={14} /> : null)}
            label={shownLabel}
            detail={triggerLabel ? triggerDetail : agent ? summary : undefined}
            muted={Boolean(triggerIcon)}
            surface={surfaceAside}
            isDefault={defaultChoice !== null && defaultAgent === defaultChoice}
            onSetDefault={
              !disabled && settled && onSetDefault && defaultChoice !== null
                ? () => onSetDefault(defaultChoice)
                : undefined
            }
            onTriggerEnter={onTriggerEnter}
            onTypeahead={(key) => {
              setInitialQuery(key)
              setOpen(true)
            }}
          />
          <DropdownMenuContent
            portalContainer={portalContainer}
            align={inline && !isSwitcher ? 'end' : 'start'}
            collisionBoundary={placement?.boundary}
            sideOffset={AGENT_LAUNCH_PICKER_SIDE_OFFSET}
            collisionPadding={tabbed ? AGENT_LAUNCH_PICKER_COLLISION_PADDING : undefined}
            side={tabbed ? placement?.side : undefined}
            // Why: capped to the chosen side's room, so Radix never flips on the content's height.
            style={
              tabbed && placement
                ? {
                    maxHeight: `min(${inline ? '25.5rem' : `${placement.maxHeight}px`}, var(--radix-dropdown-menu-content-available-height, ${placement.maxHeight}px))`
                  }
                : undefined
            }
            variant={tabbed ? 'picker' : 'default'}
            onOpenAutoFocus={(event) => {
              popupFocusReady.current = true
              if (searchInput.current) {
                event.preventDefault()
                searchInput.current.focus({ preventScroll: true })
              }
            }}
            className={
              isSwitcher && tabbed
                ? 'flex w-[min(26rem,var(--radix-dropdown-menu-content-available-width))] flex-col overflow-hidden'
                : tabbed
                  ? // Why 34rem: rail, models and the docked effort column side by side; narrow windows cap it.
                    `w-(--radix-dropdown-menu-trigger-width) max-w-(--radix-dropdown-menu-content-available-width) min-w-[min(34rem,var(--radix-dropdown-menu-content-available-width))] flex flex-col ${inline ? '' : 'overflow-hidden'}`
                  : 'min-w-64'
            }
          >
            {zeroReady ? (
              <AgentInstallOffers
                model={model}
                allowedAgent={allowedInstallAgent}
                entries={entries}
                disabled={disabled}
                leadingChoices={[
                  ...(blankTerminal ? [closing(blankTerminal)] : []),
                  ...(choices?.map(closing) ?? [])
                ]}
                hideAgentSettings
              />
            ) : tabbed ? (
              <AgentLaunchPickerDropdown
                entries={entries}
                agent={agent}
                value={value}
                draftForEntry={draftForEntry}
                draftScope={draftScope ?? ownDraftScope}
                disabled={disabled}
                selectAgentOnTab={selectAgentOnTab}
                variant={variant}
                initialQuery={initialQuery}
                searchInputRef={setSearchInput}
                defaultAgent={defaultAgent}
                onSetDefault={onSetDefault}
                onPaneChange={selectAgent}
                onPick={pick}
                onClose={close}
                choices={choices?.map(closing)}
                blankTerminal={blankTerminal ? closing(blankTerminal) : undefined}
              />
            ) : settled || getPendingEntries ? (
              <AgentLaunchPickerMenu
                draftScope={draftScope ?? ownDraftScope}
                model={model}
                entries={pendingEntries ?? entries}
                agent={agent}
                initialQuery={initialQuery}
                searchInputRef={setSearchInput}
                choices={choices}
                onSelectBlankTerminal={onSelectBlankTerminal}
                value={value}
                draftForEntry={draftForEntry}
                mode="select"
                disabled={disabled}
                setupDisabled
                onSelectAgent={selectAgent}
                defaultAgent={defaultAgent}
                onSetDefault={getPendingEntries ? undefined : onSetDefault}
                runLaunch={runLaunch}
              />
            ) : model.state === 'loading' ? (
              <AgentMenuLoadingRows count={model.placeholderCount} variant="launch" />
            ) : (
              <DropdownMenuItem disabled>{selectLabel}</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {launchDefaults && entry && draft && !setupDisabled && !entry.textGeneration
          ? portalOrInline(
              <AgentLaunchDefaultsFields
                entry={entry}
                draft={draft}
                disabled={disabled}
                onCommit={(next, surface) => onPick(entry.agent, next, entry, surface)}
              />,
              launchDefaultsContainer
            )
          : null}
      </div>
    )
  },
  (a, b) =>
    sameAgentLaunchPickerModel(a.model, b.model) &&
    shallow({ ...a, model: undefined }, { ...b, model: undefined })
)
