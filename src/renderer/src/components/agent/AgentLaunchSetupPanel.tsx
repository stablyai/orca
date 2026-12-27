import { useRef, useState, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { AgentLaunchTextModelDefault } from './AgentLaunchTextModelDefault'
import { AgentPickerModelPinMenu } from './AgentPickerModelPinMenu'
import { AgentPickerModelRow } from './AgentPickerModelRow'
import {
  agentLaunchSetupModelFilter,
  agentLaunchSetupModelRows
} from './agent-launch-setup-option-rows'
import { useAgentLaunchSetupState, useDemandSetupModelEfforts } from './agent-launch-setup-state'
import { useSetupModelHighlight } from './use-setup-model-highlight'
import { AgentPickerLegacyModelsToggle } from './AgentPickerLegacyModelsToggle'
import { usePinnedModels } from './use-pinned-models'
import { AgentLaunchInstallPrompt } from './AgentLaunchInstallPrompt'
import { AgentLaunchSetupSearchInput } from './AgentLaunchSetupSearchInput'
import { useScrollRevealScrollbar } from './agent-picker-rail-scroll'
import { offeredSurface } from './AgentLaunchOpenIn'
import { AgentPickerCatalogStatus, AgentPickerModelSkeleton } from './AgentPickerCatalogStatus'
import {
  AgentPickerChoiceRows,
  AgentPickerEmptySearch,
  AgentPickerSearchResults,
  focusSetupSearch,
  useAgentPickerSearch,
  type AgentLaunchSetupSearch
} from './agent-picker-search-rows'
import { Command, CommandList, CommandGroup } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { AgentLaunchSetupSelectFooter } from './AgentLaunchSetupFooter'
import { NativeChatSessionOptionWriteGroup } from '../native-chat/session/options/controls/NativeChatSessionOptionWriteGroup'
import {
  acceptAgentPickerArguments,
  applyAgentPickerEdit,
  type AgentPickerEdit
} from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import { agentPickerCatalogAuthoritative } from '../../../../shared/agent-launch/picker/agent-launch-picker-authority'
import type {
  AgentPickerDraft,
  AgentPickerEntry,
  AgentPickerSurface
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
  /** Rail tabs and search agent rows only browse; empty settled catalogs offer a default row. */
  browseOnTab?: boolean
  /** Lists older models with the rest instead of folding them. */
  flatModelList?: boolean
}

const unframed = (pane: ReactNode) => pane

export function AgentLaunchSetupPanel(props: AgentLaunchSetupPanelProps) {
  const { entry, draft, getDraft, disabled, search, browsing = false } = props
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
  const editDraft = (edit: AgentPickerEdit) => {
    const current = getDraft()
    if (current) {
      props.onDraftChange(applyAgentPickerEdit(entry, current, edit), edit.kind)
    }
  }
  const pickModel = (edit: AgentPickerEdit) => {
    // A live write holds model picks; the rows stay enabled so a quick write does not flash.
    if (props.optionWriteInFlight) {
      return
    }
    const current = getDraft()
    if (current && props.onPickModel) {
      props.onPickModel(applyAgentPickerEdit(entry, current, edit), takeEnterPick())
    } else {
      editDraft(edit)
    }
  }
  const [modelQuery, setModelQuery] = useState(props.initialQuery ?? '')
  const updateModelQuery = (query: string) => {
    setModelQuery(query)
    props.onSearchQueryChange?.(query)
  }
  const state = useAgentLaunchSetupState(entry, draft, disabled, props.effortDefault ?? true)
  const { models, currentModel, hasModels, catalogPending, catalogMessage, modelInArguments } =
    state
  const modelPicksDisabled = state.modelDisabled
  useDemandSetupModelEfforts(entry, currentModel)
  const installed = entry.surfaces.length > 0
  const { searching, results, agentResults, choices, choiceResults, startKey } =
    useAgentPickerSearch(search, modelQuery)
  const emptyMode = props.suppressEmptySearch
    ? 'none'
    : searching && !results.length && !agentResults.length && !choiceResults.length
      ? 'search'
      : !search && hasModels && modelQuery && agentPickerCatalogAuthoritative(entry)
        ? 'command'
        : 'none'
  const choiceList = useRef<HTMLDivElement>(null)
  const modelList = useRef<HTMLDivElement>(null)
  const pins = usePinnedModels({
    agent: entry.agent,
    target: entry.textGeneration
      ? null
      : ipcOrRuntimeTargetForHostId(normalizeExecutionHostId(entry.draftTarget?.executionHostId)),
    models,
    current: currentModel,
    searching: Boolean(modelQuery.trim()),
    results: searching ? results : undefined,
    list: modelList
  })
  const flatModelList = Boolean(props.flatModelList)
  const modelRows = agentLaunchSetupModelRows(
    entry.agent,
    searching ? [] : models,
    currentModel,
    modelQuery,
    flatModelList || pins.legacyExpanded,
    modelInArguments,
    pins.pinned
  )
  const listScrollReveal = useScrollRevealScrollbar()
  const highlight = useSetupModelHighlight(
    modelList,
    searching ? startKey : modelRows.start,
    searching ? '' : modelQuery,
    models.length,
    searching
  )
  const use = (surface: AgentPickerSurface) => {
    const current = getDraft()
    return current ? props.onUse({ ...acceptAgentPickerArguments(entry, current), surface }) : false
  }
  // Enter opens the surface switched on under Open in.
  const enterSurface = offeredSurface(entry, draft.surface)
  const renderModelRow = (model: (typeof modelRows.rows)[number]) => {
    const current =
      !browsing && (model.unlisted || (currentModel === model.id && !modelInArguments))
    return (
      <AgentPickerModelRow
        key={model.id}
        value={model.id}
        label={model.label}
        detail={modelRows.details.get(model.id)}
        legacy={Boolean(modelQuery.trim() && model.legacy)}
        pinned={pins.pinned.includes(model.id)}
        onTogglePin={pins.toggleFor(model.id)}
        drag={pins.dragFor(model.id)}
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
  const catalogBannerOutsideList = Boolean(isSwitcher && catalogMessage && !searching && hasModels)
  const catalogStatus = !catalogMessage ? null : isSwitcher && catalogPending ? (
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
          use(enterSurface)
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
          onPointerLeave={pins.menu?.open ? undefined : highlight.command.onPointerLeave}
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
              use(enterSurface)
            }
          }}
          onKeyDown={(event) => {
            if (pins.onKeyDown(event)) {
              highlight.onKeyDown(event)
              return
            }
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
          {!installed && !searching ? (
            <AgentLaunchInstallPrompt entry={entry} />
          ) : (
            <CommandList
              {...listScrollReveal}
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
                <CommandGroup>
                  {searching ? (
                    <AgentPickerSearchResults
                      {...{ results, agents: agentResults, choices: choiceResults }}
                      current={search?.current}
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
                      <AgentLaunchTextModelDefault
                        {...{ entry, modelInArguments, disabled: modelPicksDisabled }}
                        onSelect={pickModel}
                      />
                      {!hasModels &&
                      !catalogPending &&
                      installed &&
                      !searching &&
                      props.browseOnTab ? (
                        <AgentPickerModelRow
                          value={`${entry.agent}-default`}
                          label={t('agentPicker.useAgentDefault', '{{agent}} default', {
                            agent: entry.label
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
                            expanded={pins.legacyExpanded}
                            disabled={disabled}
                            selection="palette"
                            onToggle={pins.toggleLegacy}
                          />
                        ),
                        ...modelRows.legacyRows.map(renderModelRow)
                      ]}
                    </>
                  )}
                </CommandGroup>
              </NativeChatSessionOptionWriteGroup>
            </CommandList>
          )}
        </Command>
      )}
      {pins.menu ? <AgentPickerModelPinMenu {...pins.menu} /> : null}
      {catalogBannerOutsideList && (
        <div className="shrink-0 border-t border-border">{catalogStatus}</div>
      )}
      <AgentLaunchSetupSelectFooter
        {...{ entry, draft, optionRows, currentModel, installed, searching, disabled }}
        {...{ density, onEdit: editDraft, optionWriteInFlight: props.optionWriteInFlight }}
        effortSlot={isSwitcher ? null : props.effortSlot}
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
