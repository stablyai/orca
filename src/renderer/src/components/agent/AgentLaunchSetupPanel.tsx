import { useRef, useState, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { AgentLaunchTextModelDefault } from './AgentLaunchTextModelDefault'
import { AgentPickerModelRow } from './AgentPickerModelRow'
import { agentLaunchSetupModelRows } from './agent-launch-setup-option-rows'
import { useAgentLaunchSetupState } from './agent-launch-setup-state'
import { useSetupModelHighlight } from './use-setup-model-highlight'
import { AgentPickerLegacyModelsToggle } from './AgentPickerLegacyModelsToggle'
import { useLegacyModelsExpanded } from './use-legacy-models-expanded'
import { AgentLaunchInstallPrompt } from './AgentLaunchInstallPrompt'
import { AgentLaunchSetupSearchInput } from './AgentLaunchSetupSearchInput'
import { offeredSurface } from './AgentLaunchOpenIn'
import { AgentPickerCatalogStatus } from './AgentPickerCatalogStatus'
import {
  AgentPickerChoiceRows,
  AgentPickerSearchResults,
  choiceMatches,
  focusSetupSearch,
  setupRowKey,
  useReportAgentSearchMatches,
  type AgentLaunchSetupSearch
} from './agent-picker-search-rows'
import { Command, CommandList, CommandEmpty, CommandGroup } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  AgentLaunchSetupFooter,
  AgentLaunchSetupOptionBar,
  AgentLaunchSetupSelectFooter,
  type AgentLaunchSetupFooterHandle
} from './AgentLaunchSetupFooter'
import {
  acceptAgentPickerArguments,
  applyAgentPickerEdit,
  type AgentPickerEdit
} from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { agentPickerCatalogAuthoritative } from '../../../../shared/agent-launch/picker/agent-launch-picker-authority'
import {
  filterAgentPickerEntries,
  searchAgentPickerModels
} from '../../../../shared/agent-launch/picker/agent-launch-picker-search'
import type {
  AgentPickerDraft,
  AgentPickerEntry,
  AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

export type AgentLaunchSetupPanelProps = {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  getDraft: () => AgentPickerDraft | undefined
  mode?: 'launch' | 'select'
  disabled?: boolean
  autoFocus?: boolean
  terminalBlocked?: boolean
  onDraftChange: (draft: AgentPickerDraft, edit: AgentPickerEdit['kind']) => void
  onUse: (draft: AgentPickerDraft) => boolean | void | Promise<boolean>
  /** Select mode: a model pick, which takes the setup instead of only editing it. `close` when Enter picked it. */
  onPickModel?: (draft: AgentPickerDraft, close: boolean) => void
  /** The owning popup takes initial focus through this ref. */
  searchInputRef?: Ref<HTMLInputElement>
  initialQuery?: string
  /** Search every agent's models rather than this agent's. */
  search?: AgentLaunchSetupSearch
  /** A surface can name its cross-agent search without changing normal model pickers. */
  searchPlaceholder?: string
  onSearchQueryChange?: (query: string) => void
  /** Select mode's bottom section, under the effort row. */
  children?: ReactNode
  /** Frames search and models, e.g. beside the agent rail; the rows under them stay full width. */
  frame?: (pane: ReactNode) => ReactNode
  /** Optional portal slot above the rail + model pane for full-width cross-agent search. */
  searchSlot?: HTMLElement | null
  /** Select mode: a column right of the models that takes effort and speed out of the footer. */
  effortSlot?: HTMLElement | null
  /** Row and search bar density; `switcher` matches the in-chat switcher mock. */
  density?: 'model' | 'switcher'
}

const unframed = (pane: ReactNode) => pane

export function AgentLaunchSetupPanel({
  entry,
  draft,
  getDraft,
  mode = 'launch',
  disabled,
  autoFocus = true,
  terminalBlocked,
  onDraftChange,
  onUse,
  onPickModel,
  searchInputRef,
  initialQuery = '',
  search,
  searchPlaceholder,
  onSearchQueryChange,
  children,
  frame = unframed,
  searchSlot,
  effortSlot,
  density = 'model'
}: AgentLaunchSetupPanelProps) {
  const isSwitcher = density === 'switcher'
  const t = useTranslate()
  const footer = useRef<AgentLaunchSetupFooterHandle>(null)
  const enterPick = useRef(false)
  const takeEnterPick = () => {
    const close = enterPick.current
    enterPick.current = false
    return close
  }
  const editDraft = (edit: AgentPickerEdit) => {
    const current = getDraft()
    if (current) {
      onDraftChange(applyAgentPickerEdit(entry, current, edit), edit.kind)
    }
  }
  const pickModel = (edit: AgentPickerEdit) => {
    const current = getDraft()
    if (current && onPickModel) {
      onPickModel(applyAgentPickerEdit(entry, current, edit), takeEnterPick())
    } else {
      editDraft(edit)
    }
  }
  const [modelQuery, setModelQuery] = useState(initialQuery)
  const updateModelQuery = (query: string) => {
    setModelQuery(query)
    onSearchQueryChange?.(query)
  }
  const state = useAgentLaunchSetupState(entry, draft, disabled, !isSwitcher)
  const { models, currentModel, hasModels, catalogPending, catalogMessage, modelInArguments } =
    state
  const installed = entry.surfaces.length > 0
  const searching = Boolean(search && modelQuery.trim())
  const results = searching && search ? searchAgentPickerModels(search.entries, modelQuery) : []
  const agentResults =
    searching && search && !search.modelsOnly
      ? filterAgentPickerEntries(search.entries, modelQuery).filter(
          (candidate) => candidate.surfaces.length > 0
        )
      : []
  useReportAgentSearchMatches(results, agentResults, search?.onMatches)
  const choices = search?.choices ?? []
  const choiceResults = searching
    ? [...(search?.searchChoices ?? []), ...choices].filter((choice) =>
        choiceMatches(choice, modelQuery)
      )
    : []
  const choiceList = useRef<HTMLDivElement>(null)
  const [legacyExpanded, toggleLegacy] = useLegacyModelsExpanded(
    models.some((model) => model.id === currentModel && model.isLegacy)
  )
  const modelRows = agentLaunchSetupModelRows(
    searching ? [] : models,
    currentModel,
    modelQuery,
    legacyExpanded,
    modelInArguments
  )
  const modelList = useRef<HTMLDivElement>(null)
  const resultStart = results.find(
    (setup) =>
      setup.entry.agent === search?.current?.agent && setup.model.id === search.current.model
  )
  const highlight = useSetupModelHighlight(
    modelList,
    searching
      ? !agentResults.length && resultStart
        ? setupRowKey(resultStart)
        : undefined
      : modelRows.start,
    searching ? '' : modelQuery,
    models.length,
    searching
  )
  const handleUse = (surface: AgentPickerSurface) => {
    const current = getDraft()
    return current ? onUse({ ...acceptAgentPickerArguments(entry, current), surface }) : false
  }
  const use = (surface: AgentPickerSurface) =>
    mode === 'select' ? handleUse(surface) : footer.current?.launch(surface)
  // Enter opens the surface switched on under Open in; the launch card's filled button is its default.
  const enterSurface = offeredSurface(entry, mode === 'select' ? draft.surface : undefined)
  const renderModelRow = (model: (typeof modelRows.rows)[number]) => {
    const current = model.unlisted || (currentModel === model.id && !modelInArguments)
    return (
      <AgentPickerModelRow
        key={model.id}
        value={model.id}
        label={model.label}
        detail={modelRows.details.get(model.id)}
        current={current}
        disabled={state.modelDisabled}
        onSelect={() => model.unlisted || pickModel({ kind: 'choice', patch: { model: model.id } })}
      />
    )
  }
  // Hidden while searching in the launch picker; the switcher keeps its effort footer fixed.
  const optionRows = installed && (isSwitcher || !searching) ? state.optionRows : []
  const searchInput = (
    <AgentLaunchSetupSearchInput
      {...{ entry, autoFocus, catalogPending, searchPlaceholder, searching }}
      inputRef={searchInputRef}
      disabled={!search && state.modelDisabled}
      value={modelQuery}
      onValueChange={updateModelQuery}
      variant={isSwitcher ? 'switcher' : 'pill'}
      hasGlobalSearch={Boolean(search)}
    />
  )
  const catalogBannerOutsideList = Boolean(isSwitcher && catalogMessage && !searching && hasModels)
  const catalogStatus = catalogMessage ? (
    <AgentPickerCatalogStatus
      {...{ entry, message: catalogMessage, retryable: state.catalogRetryable }}
    />
  ) : null
  return (
    <div
      className={`flex w-full flex-col ${frame === unframed ? 'min-h-0' : 'shrink-0'}`}
      data-agent-launch-setup=""
      onKeyDownCapture={(event) => {
        if (isScreenSubmitShortcut(event)) {
          event.preventDefault()
          event.stopPropagation()
          const alternate = entry.surfaces.find((surface) => surface !== enterSurface)
          if (alternate && !disabled && !event.repeat) {
            use(alternate)
          }
        }
      }}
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
          ref={modelList}
          {...highlight.command}
          onPointerDownCapture={() => {
            enterPick.current = false
          }}
          onKeyDownCapture={(event) => {
            const enter = event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)
            enterPick.current = mode === 'select' && enter && !isImeOwnedKeyboardEvent(event)
            if (
              !disabled &&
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
          {searchSlot ? (
            createPortal(searchInput, searchSlot)
          ) : (
            <div className={isSwitcher ? 'shrink-0' : 'shrink-0 px-2 pt-2 pb-1'}>{searchInput}</div>
          )}
          {!installed && !searching ? (
            <AgentLaunchInstallPrompt entry={entry} />
          ) : (
            <CommandList className="max-h-56 min-h-0 scroll-py-0" data-focus-behavior="page">
              {!searching && !catalogBannerOutsideList ? catalogStatus : null}
              {searching && !results.length && !agentResults.length && !choiceResults.length ? (
                <div
                  className={
                    isSwitcher
                      ? 'px-3 py-6 text-center text-[13px] leading-5 text-muted-foreground'
                      : 'flex h-9 items-center px-2.5 text-xs text-muted-foreground'
                  }
                >
                  {t('agentPicker.noModels', 'No models match your search.')}
                </div>
              ) : null}
              {!search && hasModels && modelQuery && agentPickerCatalogAuthoritative(entry) ? (
                <CommandEmpty>
                  {t('agentPicker.noModels', 'No models match your search.')}
                </CommandEmpty>
              ) : null}
              <CommandGroup>
                {searching ? (
                  <AgentPickerSearchResults
                    agents={agentResults}
                    results={results}
                    choices={choiceResults}
                    current={search?.current}
                    disabled={disabled}
                    query={modelQuery}
                    showLegacyTag={isSwitcher}
                    onPick={(setup) => search?.onPick(setup, takeEnterPick())}
                    onPickAgent={(candidate) => search?.onPickAgent(candidate, takeEnterPick())}
                  />
                ) : (
                  <>
                    <AgentLaunchTextModelDefault
                      entry={entry}
                      disabled={state.modelDisabled}
                      modelInArguments={modelInArguments}
                      onSelect={pickModel}
                    />
                    {[
                      ...modelRows.rows.map(renderModelRow),
                      ...modelRows.legacyRows.map(renderModelRow),
                      <AgentPickerLegacyModelsToggle
                        key="legacy-toggle"
                        total={modelRows.legacyCount}
                        expanded={legacyExpanded}
                        disabled={disabled}
                        selection="palette"
                        onToggle={toggleLegacy}
                      />
                    ]}
                  </>
                )}
              </CommandGroup>
            </CommandList>
          )}
        </Command>
      )}
      {catalogBannerOutsideList && (
        <div className="shrink-0 border-t border-border">{catalogStatus}</div>
      )}
      {mode === 'select' ? (
        <>
          <AgentLaunchSetupSelectFooter
            {...{ entry, draft, optionRows, currentModel, installed, searching, disabled }}
            effortSlot={isSwitcher ? null : effortSlot}
            density={density}
            onEdit={editDraft}
          >
            {children}
          </AgentLaunchSetupSelectFooter>
          {choices.length && !searching ? (
            <AgentPickerChoiceRows
              ref={choiceList}
              {...{ choices, disabled }}
              onLeaveUp={() => focusSetupSearch(modelList.current)}
            />
          ) : null}
        </>
      ) : (
        <>
          {installed && !searching && optionRows.length > 0 ? (
            <div className="shrink-0 px-2.5 py-1.5">
              <AgentLaunchSetupOptionBar
                {...{ entry, optionRows, currentModel }}
                onEdit={editDraft}
              />
            </div>
          ) : null}
          <AgentLaunchSetupFooter
            ref={footer}
            entry={entry}
            terminalBlocked={terminalBlocked}
            disabled={disabled}
            onLaunch={(surface, prompt) => {
              const current = getDraft()
              return current
                ? onUse({
                    ...acceptAgentPickerArguments(entry, current),
                    surface,
                    ...(prompt ? { prompt } : {})
                  })
                : false
            }}
          />
        </>
      )}
    </div>
  )
}
