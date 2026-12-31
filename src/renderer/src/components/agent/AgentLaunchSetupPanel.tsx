import { useRef, useState, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { AgentLaunchTextModelDefault } from './AgentLaunchTextModelDefault'
import { piModelProviderDetail } from './agent-launch-model-label'
import { AgentPickerModelRow } from './AgentPickerModelRow'
import {
  agentLaunchSetupModelFilter,
  agentLaunchSetupModelRows
} from './agent-launch-setup-option-rows'
import { useAgentLaunchSetupState, useDemandSetupModelEfforts } from './agent-launch-setup-state'
import { useSetupModelHighlight } from './use-setup-model-highlight'
import { AgentPickerLegacyModelsToggle } from './AgentPickerLegacyModelsToggle'
import { useLegacyModelsExpanded } from './use-legacy-models-expanded'
import { AgentLaunchInstallPrompt } from './AgentLaunchInstallPrompt'
import { AgentLaunchSetupSearchInput } from './AgentLaunchSetupSearchInput'
import { useScrollRevealScrollbar } from './agent-picker-rail-scroll'
import { offeredSurface } from './AgentLaunchOpenIn'
import { AgentPickerCatalogStatus, AgentPickerModelSkeleton } from './AgentPickerCatalogStatus'
import {
  AgentPickerChoiceRows,
  AgentPickerCommandChoices,
  AgentPickerEmptySearch,
  AgentPickerSearchResults,
  focusSetupSearch,
  useAgentPickerSearch,
  type AgentLaunchSetupSearch
} from './agent-picker-search-rows'
import { CollapsePresence } from '@/components/ui/collapse'
import { Command, CommandList, CommandGroup, CommandSeparator } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { AgentLaunchSetupSelectFooter } from './AgentLaunchSetupFooter'
import { NativeChatSessionOptionWriteGroup } from '../native-chat/session/options/controls/NativeChatSessionOptionWriteGroup'
import {
  acceptAgentPickerArguments,
  applyAgentPickerEdit,
  type AgentPickerEdit
} from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { agentPickerCatalogAuthoritative } from '../../../../shared/agent-launch/picker/agent-launch-picker-authority'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

export type AgentLaunchSetupPanelProps = {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  getDraft: () => AgentPickerDraft | undefined
  disabled?: boolean
  optionWriteInFlight?: boolean
  autoFocus?: boolean
  onDraftChange: (draft: AgentPickerDraft, edit: AgentPickerEdit['kind']) => void
  onUse: (draft: AgentPickerDraft) => boolean | void | Promise<boolean>
  /** A model pick, which takes the setup instead of only editing it. `close` when Enter picked it. */
  onPickModel?: (draft: AgentPickerDraft, close: boolean) => void
  /** The owning popup takes initial focus through this ref. */
  searchInputRef?: Ref<HTMLInputElement>
  initialQuery?: string
  /** Search every agent's models rather than this agent's. */
  search?: AgentLaunchSetupSearch
  /** A surface can name its cross-agent search without changing normal model pickers. */
  searchPlaceholder?: string
  onSearchQueryChange?: (query: string) => void
  suppressEmptySearch?: boolean
  modelListHeader?: ReactNode
  /** The bottom section, under the effort row. */
  children?: ReactNode
  /** Frames search and models, e.g. beside the agent rail; the rows under them stay full width. */
  frame?: (pane: ReactNode) => ReactNode
  /** Optional portal slot above the rail + model pane for full-width cross-agent search. */
  searchSlot?: HTMLElement | null
  /** A column right of the models that takes effort and speed out of the footer. */
  effortSlot?: HTMLElement | null
  effortDefault?: boolean
  /** Row and search bar density; `switcher` matches the in-chat switcher mock. */
  density?: 'model' | 'switcher'
  /** Switcher pane showing an agent other than the committed one: suppress ✓ until a model is picked. */
  browsing?: boolean
  /** The form holds an agent outside this pane: no model or effort level looks picked. */
  unpicked?: boolean
  /** Rail tabs and search agent rows only browse; empty settled catalogs offer a default row. */
  browseOnTab?: boolean
  /** Lists older models with the rest instead of folding them. */
  flatModelList?: boolean
}

const unframed = (pane: ReactNode) => pane

export function AgentLaunchSetupPanel(props: AgentLaunchSetupPanelProps) {
  const { entry, draft, getDraft, disabled } = props
  const state = useAgentLaunchSetupState(entry, draft, disabled, props.effortDefault ?? true)
  useDemandSetupModelEfforts(entry, state.currentModel)
  const editDraft = (edit: AgentPickerEdit) => {
    const current = getDraft()
    if (current) {
      props.onDraftChange(applyAgentPickerEdit(entry, current, edit), edit.kind)
    }
  }
  const pickModel = (edit: AgentPickerEdit, close: boolean) => {
    const current = getDraft()
    if (current && props.onPickModel) {
      props.onPickModel(applyAgentPickerEdit(entry, current, edit), close)
    } else {
      editDraft(edit)
    }
  }
  return (
    <AgentLaunchModelList
      {...props}
      agent={entry.agent}
      label={entry.label}
      state={state}
      onEdit={editDraft}
      onPick={pickModel}
      onUse={() => {
        const current = getDraft()
        if (current) {
          props.onUse({
            ...acceptAgentPickerArguments(entry, current),
            surface: offeredSurface(entry, draft.surface)
          })
        }
      }}
    />
  )
}

type ModelListProps = Omit<
  AgentLaunchSetupPanelProps,
  'entry' | 'draft' | 'getDraft' | 'onDraftChange' | 'onUse' | 'onPickModel'
> & {
  entry?: AgentPickerEntry
  draft?: AgentPickerDraft
  agent: string
  label: string
  state: Omit<ReturnType<typeof useAgentLaunchSetupState>, 'argumentsView'>
  onEdit: (edit: AgentPickerEdit) => void
  onPick: (edit: AgentPickerEdit, close: boolean) => void
  onUse: () => void
}

export function AgentLaunchModelList(props: ModelListProps) {
  const { entry, draft, state, disabled, search, browsing = false } = props
  const frame = props.frame ?? unframed
  const density = props.density ?? 'model'
  const isSwitcher = density === 'switcher'
  const t = useTranslate()
  const enterPick = useRef(false)
  const takeEnterPick = () => {
    const close = enterPick.current
    enterPick.current = false
    return close
  }
  const pickModel = (edit: AgentPickerEdit) => {
    if (!props.optionWriteInFlight) {
      props.onPick(edit, takeEnterPick())
    }
  }
  const [modelQuery, setModelQuery] = useState(props.initialQuery ?? '')
  const updateModelQuery = (query: string) => {
    setModelQuery(query)
    props.onSearchQueryChange?.(query)
  }
  const { models, currentModel, hasModels, catalogPending, catalogMessage, modelInArguments } =
    state
  const modelPicksDisabled = state.modelDisabled
  // Why: a custom chat pane has no agent entry, so no catalog to demand model efforts from —
  // the stub keeps the hook unconditional with `needs` false.
  useDemandSetupModelEfforts(
    entry ?? {
      ownerKey: undefined,
      agent: props.agent as TuiAgent,
      catalog: { origin: 'unknown' as const }
    },
    currentModel
  )
  const installed = !entry || entry.surfaces.length > 0
  const {
    searching,
    results,
    agentResults,
    choices,
    listChoices,
    choiceResults,
    startKey,
    namedOtherAgent
  } = useAgentPickerSearch(search, modelQuery, (tab, model) => {
    if (props.optionWriteInFlight) {
      return
    }
    const close = takeEnterPick()
    updateModelQuery('')
    tab.onSelect(Boolean(model))
    if (model) {
      tab.customChat.onPick(model)
      if (close) {
        search?.onClose?.()
      }
    }
  })
  const emptyMode = props.suppressEmptySearch
    ? 'none'
    : searching && !results.length && !agentResults.length && !choiceResults.length
      ? 'search'
      : !search && entry && hasModels && modelQuery && agentPickerCatalogAuthoritative(entry)
        ? 'command'
        : 'none'
  const choiceList = useRef<HTMLDivElement>(null)
  const flatModelList = Boolean(props.flatModelList)
  const [legacyExpanded, toggleLegacy] = useLegacyModelsExpanded(
    !flatModelList && models.some((model) => model.id === currentModel && model.isLegacy)
  )
  const modelRows = agentLaunchSetupModelRows(
    props.agent,
    searching ? [] : models,
    currentModel,
    modelQuery,
    flatModelList || legacyExpanded,
    modelInArguments
  )
  const modelList = useRef<HTMLDivElement>(null)
  const listScrollReveal = useScrollRevealScrollbar()
  const highlight = useSetupModelHighlight(
    modelList,
    searching ? startKey : props.unpicked ? undefined : modelRows.start,
    searching ? '' : modelQuery,
    models.length,
    searching
  )

  const renderModelRow = (model: (typeof modelRows.rows)[number]) => {
    const current =
      !browsing && (model.unlisted || (currentModel === model.id && !modelInArguments))
    return (
      <AgentPickerModelRow
        key={model.id}
        value={model.id}
        label={model.label}
        detail={(entry && piModelProviderDetail(entry, model)) ?? modelRows.details.get(model.id)}
        legacy={Boolean(modelQuery.trim() && model.legacy)}
        current={current}
        disabled={modelPicksDisabled}
        onSelect={() =>
          (!browsing && model.unlisted) || pickModel({ kind: 'choice', patch: { model: model.id } })
        }
      />
    )
  }
  // Hidden while searching in the launch picker; the switcher keeps its effort footer fixed.
  const optionRows = installed && (isSwitcher || !searching) ? state.optionRows : []
  const searchInput = (
    <AgentLaunchSetupSearchInput
      {...{ entry, catalogPending, searching }}
      agentLabel={props.label}
      autoFocus={props.autoFocus ?? true}
      searchPlaceholder={props.searchPlaceholder}
      inputRef={props.searchInputRef}
      disabled={!search && modelPicksDisabled}
      value={modelQuery}
      onValueChange={updateModelQuery}
      variant={isSwitcher ? 'switcher' : 'pill'}
      hasGlobalSearch={Boolean(search)}
    />
  )
  const choiceGroup =
    !searching && listChoices.length ? (
      <CommandGroup>
        <AgentPickerCommandChoices choices={listChoices} disabled={disabled} />
      </CommandGroup>
    ) : null
  const catalogBannerOutsideList = Boolean(isSwitcher && catalogMessage && !searching && hasModels)
  const catalogStatus =
    !entry || !catalogMessage ? null : isSwitcher && catalogPending ? (
      <AgentPickerModelSkeleton label={catalogMessage} />
    ) : (
      <AgentPickerCatalogStatus
        {...{ entry, message: catalogMessage, retryable: state.catalogRetryable }}
      />
    )
  return (
    <div
      className={`flex w-full flex-col ${frame === unframed ? 'min-h-0' : 'shrink-0'}`}
      data-agent-launch-setup=""
      onKeyDown={(event) => {
        highlight.endKey()
        event.stopPropagation()
        if (
          !disabled &&
          !isImeOwnedKeyboardEvent(event) &&
          event.key === 'Enter' &&
          (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        ) {
          event.preventDefault()
          props.onUse()
        }
      }}
    >
      {frame(
        <Command
          surface="inline"
          density={density}
          shouldFilter={!search}
          filter={search ? undefined : agentLaunchSetupModelFilter}
          ref={modelList}
          {...highlight.command}
          onPointerDownCapture={() => {
            enterPick.current = false
          }}
          onKeyDownCapture={(event) => {
            const enter = event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)
            enterPick.current = enter && !isImeOwnedKeyboardEvent(event)
            if (
              !disabled &&
              !props.optionWriteInFlight &&
              installed &&
              !searching &&
              !isImeOwnedKeyboardEvent(event) &&
              enter &&
              event.currentTarget.querySelector(
                '[cmdk-item][data-selected="true"][data-current="true"]'
              )
            ) {
              event.preventDefault()
              event.stopPropagation()
              props.onUse()
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' && !searching && choices.length) {
              const items = event.currentTarget.querySelectorAll(
                '[cmdk-item]:not([data-disabled="true"])'
              )
              const selected = event.currentTarget.querySelector(
                '[cmdk-item][data-selected="true"]'
              )
              if (!items.length || selected === [...items].at(-1)) {
                event.preventDefault()
                choiceList.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
                return
              }
            }
            highlight.onKeyDown(event)
            if (event.key === 'Enter') {
              event.stopPropagation()
            }
          }}
        >
          {props.searchSlot ? (
            createPortal(searchInput, props.searchSlot)
          ) : (
            <div className={isSwitcher ? 'shrink-0' : 'shrink-0 px-2 pt-2 pb-1'}>{searchInput}</div>
          )}
          {entry && !installed && !searching ? (
            <>
              <AgentLaunchInstallPrompt entry={entry} />
              {choiceGroup ? (
                <CommandList {...listScrollReveal} className="max-h-56 min-h-0 scroll-py-0">
                  {choiceGroup}
                </CommandList>
              ) : null}
            </>
          ) : (
            <CommandList
              {...listScrollReveal}
              animateHeight
              className="max-h-56 min-h-0 scroll-py-0"
              data-focus-behavior="page"
              aria-busy={props.optionWriteInFlight}
            >
              {!searching && !catalogBannerOutsideList ? catalogStatus : null}
              <AgentPickerEmptySearch
                mode={emptyMode}
                switcher={isSwitcher}
                label={t('agentPicker.noModels', 'No models match your search.')}
              />
              {props.modelListHeader}
              <NativeChatSessionOptionWriteGroup busy={Boolean(props.optionWriteInFlight)}>
                {searching ? (
                  <AgentPickerSearchResults
                    {...{ results, agents: agentResults, choices: choiceResults }}
                    current={search?.current}
                    paneAgent={search?.paneAgent}
                    namedOtherAgent={namedOtherAgent}
                    disabled={disabled}
                    query={modelQuery}
                    showLegacyTag
                    onPick={(setup) => {
                      if (props.optionWriteInFlight) {
                        return
                      }
                      const close = takeEnterPick()
                      if (!close) {
                        updateModelQuery('')
                      }
                      search?.onPick(setup, close)
                    }}
                    onPickAgent={(candidate) => {
                      const close = takeEnterPick()
                      if (!close || props.browseOnTab) {
                        updateModelQuery('')
                      }
                      search?.onPickAgent(candidate, close)
                    }}
                  />
                ) : (
                  <>
                    {entry && (
                      <AgentLaunchTextModelDefault
                        {...{ entry, modelInArguments, disabled: modelPicksDisabled }}
                        onSelect={pickModel}
                      />
                    )}
                    {!hasModels &&
                    !catalogPending &&
                    installed &&
                    !searching &&
                    props.browseOnTab ? (
                      <AgentPickerModelRow
                        value={`${props.agent}-default`}
                        label={t('agentPicker.useAgentDefault', '{{agent}} default', {
                          agent: props.label
                        })}
                        current={!browsing && !currentModel}
                        disabled={modelPicksDisabled}
                        onSelect={() => pickModel({ kind: 'choice', patch: {} })}
                      />
                    ) : null}
                    {[
                      ...modelRows.rows.map(renderModelRow),
                      flatModelList ? null : (
                        <AgentPickerLegacyModelsToggle
                          key="legacy-toggle"
                          total={modelRows.legacyCount}
                          expanded={legacyExpanded}
                          disabled={disabled}
                          selection="palette"
                          onToggle={toggleLegacy}
                        />
                      ),
                      ...modelRows.legacyRows.map(renderModelRow)
                    ]}
                  </>
                )}
                {choiceGroup ? <CommandSeparator /> : null}
                {choiceGroup}
              </NativeChatSessionOptionWriteGroup>
            </CommandList>
          )}
        </Command>
      )}
      <CollapsePresence
        value={catalogBannerOutsideList ? catalogStatus : null}
        className="shrink-0"
      >
        {(status) => <div className="border-t border-border">{status}</div>}
      </CollapsePresence>
      <AgentLaunchSetupSelectFooter
        {...{ entry, draft, optionRows, currentModel, installed, searching, disabled }}
        {...{ density, onEdit: props.onEdit, optionWriteInFlight: props.optionWriteInFlight }}
        effortSlot={isSwitcher ? null : props.effortSlot}
        unpicked={props.unpicked}
      >
        {props.children}
      </AgentLaunchSetupSelectFooter>
      {choices.length && !searching ? (
        <AgentPickerChoiceRows
          ref={choiceList}
          {...{ choices, disabled }}
          onLeaveUp={() => focusSetupSearch(modelList.current)}
        />
      ) : null}
    </div>
  )
}
