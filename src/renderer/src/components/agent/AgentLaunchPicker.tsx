import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { shallow } from '@/store/shallow'
import { sameAgentLaunchPickerModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentProps, ComponentType, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Terminal } from 'lucide-react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { sayStartPageSessionOption } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { AgentMenuLoadingRows } from './launch-menu/AgentMenuLoadingRows'
import { rowLabel } from './launch-menu/agent-menu-row-presentation'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { useAgentPickerDraftScope } from './agent-launch-picker-drafts'
import type { AgentLaunchPickerMenu } from './AgentLaunchPickerMenu'
import type { AgentPickerRailVariant } from './AgentPickerAgentRail'
import { isAgentMenuZeroReady } from '../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { AgentLaunchPickerTrigger, agentSurfaceName } from './AgentLaunchPickerTriggerLabel'
import { useAgentLaunchPickerTypedQuery } from './use-agent-launch-picker-typed-query'
import type { AgentLaunchDefaultsFields } from './AgentLaunchDefaultsFields'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import { agentPickerBlankTerminalMatches } from '@/lib/agent-catalog/agent-picker-search'
import {
  agentLaunchSetupState,
  agentLaunchSetupSummaryParts,
  rememberPickedAgentModel,
  usePickedAgentModel
} from './agent-launch-setup-state'
import { useAgentLaunchPickerInventory } from './use-agent-launch-picker-inventory'
import { closedAgentPickerReads } from './use-closed-agent-picker-inventory'
import {
  readAgentLaunchPickerPlacement,
  type AgentLaunchPickerPlacement
} from './agent-launch-picker-placement'
import {
  useAgentLaunchPickerEffortStep,
  type AgentLaunchPickerEffortStep
} from './use-agent-launch-picker-effort-step'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

const AGENT_LAUNCH_PICKER_SIDE_OFFSET = 4
const AGENT_LAUNCH_PICKER_COLLISION_PADDING = 8
const PLACEMENT_GAP = AGENT_LAUNCH_PICKER_SIDE_OFFSET + AGENT_LAUNCH_PICKER_COLLISION_PADDING

// The open menu's rows, search and setup card load apart from the closed field; mounting warms them.
// Contained in the popup's own boundary so a failed chunk never unmounts the composer or settings pane.
const AgentLaunchPickerPopupBody = lazyWithPreload(() => import('./AgentLaunchPickerPopupBody'), {
  reloadKey: 'agent-launch-picker-popup',
  canRecover: () => false
})

const portalOrInline = (node: ReactNode, container: HTMLElement | null | undefined) =>
  container ? createPortal(node, container) : container === undefined ? node : null

/** A form's agent field. Forms own selection; the dropdown shares its setup card with the new-tab menu. */
export const AgentLaunchPicker = memo(
  function AgentLaunchPicker({
    model,
    entries: suppliedEntries,
    getPendingEntries,
    triggerLabel,
    triggerDetail,
    triggerIcon,
    effort,
    chatModel,
    stepEffortRef,
    defaultModelLabel,
    inline,
    draftScope,
    worktreeId,
    seedSource,
    value,
    draftForEntry,
    agent,
    disabled,
    setupDisabled: disableSetup,
    selectAgentOnTab,
    browseOnTab,
    variant,
    modelPicker,
    agentsLoading,
    portalContainer,
    emptyLabel,
    cli,
    shownSurface,
    choices,
    onSelectBlankTerminal,
    onTriggerEnter,
    onOpenChange,
    onCloseAutoFocus,
    onCatalogOpen,
    defaultAgent,
    onSetDefault,
    launchDefaults: LaunchDefaultsFields,
    launchDefaultsContainer,
    onPick
  }: {
    model: NewTabAgentMenuModel
    entries?: AgentPickerEntry[]
    /** Agent-only picks while the host resolves launch options. */
    getPendingEntries?: () => AgentPickerEntry[]
    triggerLabel?: string
    /** Muted after triggerLabel, as the launch summary follows an agent's name. */
    triggerDetail?: string
    /** In place of the agent's icon, with triggerLabel, for a choice that names no agent: the
     *  label reads muted, as a placeholder. */
    triggerIcon?: ReactNode
    /** Model already resolved by the owning settings page, for the trigger summary only. */
    defaultModelLabel?: string
    /** 'chip' is the chat toolbar's model pill, for a box that becomes a chat. */
    inline?: boolean | 'chip'
    draftScope?: object
    worktreeId?: string
    /** 'chat' when the pick opens an interactive chat, which starts on the model last picked in one. */
    seedSource?: 'configured' | 'chat'
    value?: AgentPickerDraft
    draftForEntry?: (entry: AgentPickerEntry) => AgentPickerDraft
    agent: AgentPickerEntry['agent'] | null
    disabled?: boolean
    /** Agents only: no models, effort or Open as. */
    setupDisabled?: boolean
    /** Apply agent tabs directly and omit the launch surface footer. */
    selectAgentOnTab?: boolean
    /** Rail tabs and search agent rows only browse; picking a model commits. */
    browseOnTab?: boolean
    variant?: AgentPickerRailVariant
    /** Uses the flat model-and-bot picker instead of the agent-rail dropdown. */
    modelPicker?: boolean
    /** The host is still answering which agents it has, so the model picker holds its place. */
    agentsLoading?: boolean
    portalContainer?: HTMLElement | null
    emptyLabel?: string
    /** True when this launch is the terminal, so the closed field says "(CLI)". */
    cli?: boolean
    /** Where this launch opens when the form decides it, e.g. a picked copy's own Chat | CLI. */
    shownSurface?: AgentPickerDraft['surface']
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
    /** Settings forms: the picked agent's Permissions and Arguments, as fields under the picker.
     *  Passed in so forms without them never load the editor. */
    launchDefaults?: ComponentType<ComponentProps<typeof AgentLaunchDefaultsFields>>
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
  } & AgentLaunchPickerEffortStep &
    Pick<ComponentProps<typeof DropdownMenuContent>, 'onCloseAutoFocus'>) {
    const t = useTranslate()
    const isSwitcher = variant === 'switcher'
    const usesModelPicker = modelPicker ?? (inline === 'chip' && isSwitcher)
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
    // A model picker opened before the agents were known becomes one once they are.
    const pending = menu === 'pending' && !(usesModelPicker && !getPendingEntries)
    const setupDisabled = disableSetup || pending
    const pendingEntries = useMemo(
      () => (open ? getPendingEntries?.() : undefined),
      [open, getPendingEntries]
    )
    const leading = choices?.filter((choice) => choice.leading).length ?? 0
    // Why: typing on the closed trigger opens the menu with that key already in the search field.
    const { initialQuery, setInitialQuery, loadingRows, onLoadingKeyDown } =
      useAgentLaunchPickerTypedQuery()
    const [placement, setPlacement] = useState<AgentLaunchPickerPlacement>()
    const setOpen = useCallback(
      (next: boolean) => {
        if (!next) {
          popupFocusReady.current = false
          setInitialQuery('')
        } else if (trigger.current) {
          setPlacement(
            readAgentLaunchPickerPlacement(trigger.current, PLACEMENT_GAP, !!inline, leading)
          )
        }
        setMenu(!next ? 'closed' : getPendingEntries ? 'pending' : 'open')
        onOpenChange?.(next)
      },
      [inline, onOpenChange, leading, getPendingEntries, setInitialQuery]
    )
    const [selected, setSelected] = useState<AgentPickerEntry['agent']>()
    const observedEntries = useAgentLaunchPickerInventory(
      worktreeId,
      model,
      (open || Boolean(LaunchDefaultsFields)) && !setupDisabled && !suppliedEntries,
      (open ? selected : undefined) ?? agent ?? undefined,
      seedSource,
      closedAgentPickerReads(usesModelPicker, !setupDisabled && triggerLabel === undefined, value)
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
    const chosen = !LaunchDefaultsFields && !suppliedEntries && (usesModelPicker ? 'options' : true)
    const entry = entries.find((entry) => entry.agent === agent)
    const draft = entry
      ? ((value?.agent === entry.agent ? value : undefined) ??
        draftForEntry?.(entry) ??
        agentPickerDraft(entry))
      : undefined
    const recordPick = useAgentLaunchPickerEffortStep(
      { effort, stepEffortRef },
      entry,
      draft,
      open || disabled || setupDisabled,
      onPick
    )
    const pick = useCallback<typeof onPick>(
      (picked, next, from, surface, permissionPicked) => {
        if (next && from) {
          rememberPickedAgentModel(from, next)
          recordPick(from)
        }
        onPick(picked, next, from, surface, permissionPicked)
      },
      [onPick, recordPick]
    )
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
    const summary = useMemo((): { model?: string; options: string[]; parts: string[] } => {
      if (!entry || !summaryKey) {
        return { options: [], parts: [] }
      }
      const [, parsed]: [unknown, AgentPickerDraft] = JSON.parse(summaryKey)
      const modelId = parsed.choices.model
      const listed =
        entry.catalog.origin !== 'unknown' &&
        entry.catalog.models.some((model) => model.id === modelId)
      const state = agentLaunchSetupState(
        pickedModel && !listed
          ? {
              ...entry,
              catalog: {
                origin: 'probe',
                fetchedAt: 0,
                models: [
                  ...(entry.catalog.origin === 'unknown' ? [] : entry.catalog.models),
                  pickedModel
                ]
              }
            }
          : entry,
        parsed
      )
      const { model, level, fast, speedLabel } = agentLaunchSetupSummaryParts(
        entry,
        state,
        defaultModelLabel,
        chosen,
        inline === 'chip' ? sayStartPageSessionOption : undefined
      )
      const speed = fast || inline === 'chip' ? speedLabel : undefined
      const options = [level, speed].filter((part): part is string => Boolean(part))
      return { model, options, parts: model ? [model, ...options] : options }
    }, [entry, summaryKey, pickedModel, defaultModelLabel, chosen, inline])
    const setupShown = entry && !setupDisabled && !selectAgentOnTab && !entry.textGeneration
    const formSurface = shownSurface ?? draft?.surface ?? entry?.defaultSurface
    const surface = cli ? 'terminal' : setupShown ? formSurface : undefined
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
    // The pill leads with the model, as a chat's does, and says when it opens a terminal instead.
    const terminalPill =
      inline === 'chip' && agent && triggerLabel === undefined && surface === 'terminal'
    const shownLabel =
      triggerLabel ??
      (terminalPill ? (summary.model ?? entry?.label ?? getAgentLabel(agent)) : agentLabel)
    const inTerminal = t('agentPicker.inTerminal', 'in terminal')
    const shownDetail = triggerLabel
      ? triggerDetail
      : terminalPill
        ? summary.options.join(' ')
        : agent
          ? summary.parts.join(' · ')
          : undefined
    const triggerName =
      shownLabel === selectLabel
        ? selectLabel
        : `${selectLabel}, ${[shownLabel, shownDetail].filter(Boolean).join(' ')}${surfaceAside ? `, ${agentSurfaceName(surfaceAside, t)}` : terminalPill ? `, ${inTerminal}` : ''}`
    const close = useCallback(() => setOpen(false), [setOpen])
    useEffect(() => AgentLaunchPickerPopupBody.preload(), [])
    // Why: with no entries the setup dropdown has nothing to search and renders blank.
    const searchable = setupDisabled || entries.length > 0
    const zeroReady =
      !pending && isAgentMenuZeroReady(model) && !(searchable && initialQuery.trim())
    const settled = model.state === 'settled'
    const loading = usesModelPicker && pending && Boolean(agentsLoading)
    const tabbed = loading || (settled && !setupDisabled && !zeroReady)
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
    const defaultChoice =
      triggerLabel !== undefined && (inline !== 'chip' || Boolean(triggerIcon))
        ? null
        : (agent ?? (onSelectBlankTerminal ? 'blank' : null))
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
            icon={
              triggerIcon ??
              (agent ? <AgentVariantIcon agent={agent} size={inline === 'chip' ? 12 : 14} /> : null)
            }
            label={shownLabel}
            detail={shownDetail}
            effortOf={{ agent, model: chatModel, effort }}
            muted={Boolean(triggerIcon)}
            surface={surfaceAside}
            terminalBadge={Boolean(terminalPill)}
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
            {...{ portalContainer, onCloseAutoFocus }}
            align={inline === 'chip' || (inline && !isSwitcher) ? 'end' : 'start'}
            collisionBoundary={placement?.boundary}
            sideOffset={AGENT_LAUNCH_PICKER_SIDE_OFFSET}
            collisionPadding={tabbed ? AGENT_LAUNCH_PICKER_COLLISION_PADDING : undefined}
            side={tabbed ? placement?.side : undefined}
            // Why: capped to the chosen side's room, so Radix never flips on the content's height.
            style={
              tabbed && placement
                ? {
                    // One height for every state, so nothing that loads or folds resizes the model picker.
                    [usesModelPicker ? 'height' : 'maxHeight']:
                      `min(${usesModelPicker ? '28rem' : inline ? '25.5rem' : `${placement.maxHeight}px`}, var(--radix-dropdown-menu-content-available-height, ${placement.maxHeight}px))`
                  }
                : undefined
            }
            surface={(isSwitcher || usesModelPicker) && tabbed ? 'translucent' : undefined}
            variant={tabbed ? 'picker' : 'default'}
            onKeyDown={(event) => {
              if (
                usesModelPicker &&
                tabbed &&
                event.key === 'Enter' &&
                !isImeOwnedKeyboardEvent(event) &&
                event.target === event.currentTarget
              ) {
                event.preventDefault()
                close()
                return
              }
              if (!zeroReady) {
                onLoadingKeyDown(event)
              }
            }}
            // The model list's first Escape clears its search.
            onEscapeKeyDown={(event) => {
              if (usesModelPicker && tabbed && searchInput.current?.value) {
                event.preventDefault()
              }
            }}
            onOpenAutoFocus={(event) => {
              popupFocusReady.current = true
              if (searchInput.current) {
                event.preventDefault()
                searchInput.current.focus({ preventScroll: true })
              }
            }}
            className={
              usesModelPicker && tabbed
                ? 'flex w-[min(20rem,var(--radix-dropdown-menu-content-available-width))] flex-col overflow-hidden'
                : isSwitcher && tabbed
                  ? 'flex w-[min(26rem,var(--radix-dropdown-menu-content-available-width))] flex-col overflow-hidden'
                  : tabbed
                    ? // Why 34rem: rail, models and the docked effort column side by side; narrow windows cap it.
                      `w-(--radix-dropdown-menu-trigger-width) max-w-(--radix-dropdown-menu-content-available-width) min-w-[min(34rem,var(--radix-dropdown-menu-content-available-width))] flex flex-col ${inline ? '' : 'overflow-hidden'}`
                    : 'min-w-64'
            }
          >
            {zeroReady || tabbed || settled || getPendingEntries ? (
              <RecoverableRenderErrorBoundary
                boundaryId="agent-launch-picker.popup"
                surface="overlay"
                compact
              >
                <AgentLaunchPickerPopupBody.WithFallback
                  recoveryEnabled={false}
                  fallback={
                    <div ref={loadingRows}>
                      <AgentMenuLoadingRows count={3} variant="launch" />
                    </div>
                  }
                  view={zeroReady ? 'offers' : tabbed ? 'dropdown' : 'menu'}
                  model={model}
                  entries={entries}
                  pendingEntries={pendingEntries}
                  pending={Boolean(getPendingEntries)}
                  agent={agent}
                  value={value}
                  draftForEntry={draftForEntry}
                  draftScope={draftScope ?? ownDraftScope}
                  disabled={disabled}
                  selectAgentOnTab={selectAgentOnTab}
                  browseOnTab={browseOnTab}
                  variant={variant}
                  modelPicker={usesModelPicker}
                  loading={loading}
                  initialQuery={initialQuery}
                  onPendingQueryChange={pending ? setInitialQuery : undefined}
                  searchInputRef={setSearchInput}
                  defaultAgent={defaultAgent}
                  onSetDefault={onSetDefault}
                  onSelectAgent={selectAgent}
                  onPick={pick}
                  onClose={close}
                  shownSurface={shownSurface}
                  choices={choices}
                  blankTerminal={blankTerminal}
                  onSelectBlankTerminal={onSelectBlankTerminal}
                  runLaunch={runLaunch}
                />
              </RecoverableRenderErrorBoundary>
            ) : model.state === 'loading' ? (
              <AgentMenuLoadingRows count={model.placeholderCount} variant="launch" />
            ) : (
              <DropdownMenuItem disabled>{selectLabel}</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {LaunchDefaultsFields && entry && draft && !setupDisabled && !entry.textGeneration
          ? portalOrInline(
              <LaunchDefaultsFields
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
