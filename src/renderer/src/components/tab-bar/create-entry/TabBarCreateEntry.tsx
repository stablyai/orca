import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { recomputeOn } from '@/lib/recompute-on'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { useRuntimeFileListForWorktree } from '../../file-actions/quick-open/quick-open-file-list'
import { createTabEntryAbsolutePathPolicySelector } from './tab-create-entry-local-path'
import { useTabCreateEntryOptions } from './use-tab-create-entry-options'
import { isTabEntryAbsolutePathLike } from './tab-create-entry-path-validation'
import {
  matchingAgentLaunchOptions,
  tabAgentLaunchOptionDisabled
} from './tab-agent-launch-options'
import { findMatchingTabCreateMenuOptions } from '../create-menu/tab-create-menu-options'
import { getActiveOptionId, type ActiveOption } from './tab-create-entry-active-option'
import { useEntrySetupSubmenu, RESULT_LISTBOX_ID, resultOptionDomId } from './TabBarCreateEntryRow'
import { TabBarCreateEntryResults } from './TabBarCreateEntryResults'
import { placeHistoryRowsInEntryOptions } from './tab-create-entry-history-placement'
import { useOmniboxBrowserHistory } from './use-omnibox-browser-history'
import {
  useTabEntryMenuOpenFocus,
  useTabEntryMenuReturnFocus
} from './use-tab-entry-menu-return-focus'
import { activateOpenTabSearchResult } from './open-tab-selection-routing'
import { useTabCreateEntrySearchResults } from './use-tab-create-entry-search-results'
import { DEFAULT_SEARCH_ENGINE } from '../../../../../shared/browser/navigation/browser-url'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useFileListWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { isQuickOpenQueryTooLarge } from '../../../../../shared/quick-open/quick-open-path-search'
import { parseForcedSearchQuery } from './tab-create-entry-forced-search'
import { useNetworkSafeTabEntrySelection } from './tab-create-entry-network-selection'
import { useTabCreateEntryDomainSubmit } from './use-tab-create-entry-domain-submit'
import {
  getHostClassificationReadiness,
  useListedDomainParserReady
} from './tab-create-entry-url-classification'
import { focusTabEntryMenuItemAtEdge } from './tab-create-entry-keyboard-focus'
import {
  TabEntrySelectionRequired,
  getTabEntryChooseActionMessage,
  getTabEntryOmniboxPlaceholder
} from './tab-create-entry-copy'
import { EMPTY_AGENT_OPTIONS, EMPTY_MENU_OPTIONS } from './tab-create-entry-empty-options'
import type { TabEntryActionClassification } from './tab-create-entry-classifier'
import type { TabBarCreateEntryProps } from './tab-create-entry-props'
import { useTranslate } from '@/i18n/use-translate'
import {
  filterCustomTerminalAgentMenuOptions,
  type CustomTerminalAgentMenuOption
} from '@/lib/agent-session/launch/custom-terminal/custom-terminal-agent-menu'

const EMPTY_CUSTOM_TERMINAL_OPTIONS: readonly CustomTerminalAgentMenuOption[] = []

export default function TabBarCreateEntry(props: TabBarCreateEntryProps): React.JSX.Element {
  return <TabBarCreateEntrySession key={String(props.menuOpen)} {...props} />
}

function TabBarCreateEntrySession({
  agentOptions = EMPTY_AGENT_OPTIONS,
  agentPickerEntries,
  excludedTabId,
  groupId,
  menuOpen,
  menuOptions = EMPTY_MENU_OPTIONS,
  onDidOpenEntry,
  onLaunchAgent,
  onLaunchAgentOption,
  customTerminalAgentOptions = EMPTY_CUSTOM_TERMINAL_OPTIONS,
  onLaunchCustomTerminalAgent,
  onOpenDefaultTerminal,
  onOpenEntry,
  onQueryChange,
  onQueueSwitchFocus,
  onSelectMenuOption,
  terminalPending,
  worktreeId
}: TabBarCreateEntryProps): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const [guidance, setSelectionGuidance] = useState<string | TabEntrySelectionRequired | null>(null)
  const refused = guidance instanceof TabEntrySelectionRequired
  const selectionGuidance = refused ? guidance.message : guidance
  // null = follow ranking (deferred tabs can prepend); set on arrow keys only.
  const [pinnedOptionId, setPinnedOptionId] = useState<string | null>(null)
  const setupSubmenu = useEntrySetupSubmenu()
  const inputRef = useRef<HTMLInputElement>(null)
  const submissionIdRef = useRef(0)
  useEffect(
    () => () => {
      submissionIdRef.current += 1
    },
    []
  )
  const fileList = useRuntimeFileListForWorktree({ enabled: menuOpen, worktreeId })
  const rawQueryOversized = isQuickOpenQueryTooLarge(query)
  const forcedSearch = parseForcedSearchQuery(query)
  const terminalQueryMode = rawQueryOversized || forcedSearch.forced
  const tabResults = useTabCreateEntrySearchResults({
    enabled: menuOpen && !terminalQueryMode,
    excludedTabId,
    query,
    worktreeId,
    retainedResultId: pinnedOptionId
  })
  const shouldResolveAbsolutePaths =
    menuOpen && !terminalQueryMode && isTabEntryAbsolutePathLike(query.trim())
  const absolutePathPolicySelector = useMemo(
    () =>
      createTabEntryAbsolutePathPolicySelector(worktreeId, {
        skip: !shouldResolveAbsolutePaths
      }),
    [shouldResolveAbsolutePaths, worktreeId]
  )
  const { allowAbsolutePaths, platform: localPlatform } = useAppStore(absolutePathPolicySelector)
  // Deduplicate using the workspace filesystem; the client platform cannot establish path case sensitivity.
  const worktree = useFileListWorktree(menuOpen ? worktreeId : null)
  const worktreePath = workspaceFileRoot(worktree)
  const searchEngine = useAppStoreKey(
    'browserDefaultSearchEngine',
    (browserDefaultSearchEngine) => browserDefaultSearchEngine ?? DEFAULT_SEARCH_ENGINE
  )

  useTabEntryMenuReturnFocus(inputRef, menuOpen)

  useTabEntryMenuOpenFocus(inputRef, menuOpen)

  const matchingMenuOptions = useMemo(
    () =>
      terminalQueryMode ? EMPTY_MENU_OPTIONS : findMatchingTabCreateMenuOptions(query, menuOptions),
    [menuOptions, query, terminalQueryMode]
  )
  const options = useTabCreateEntryOptions({
    allowAbsolutePaths,
    fileList,
    hasMatchingMenuOptions: matchingMenuOptions.length > 0,
    localPlatform,
    query,
    searchEngine,
    tabResults,
    taskMembers:
      worktreePath === worktree?.taskFolderRoot ? worktree?.taskFolderMembers : undefined,
    worktreePath
  })
  const historyRows = useOmniboxBrowserHistory({
    enabled: menuOpen && !terminalQueryMode,
    query,
    tabResults
  })
  const matchingAgentOptions = useMemo(
    () =>
      terminalQueryMode
        ? EMPTY_AGENT_OPTIONS
        : matchingAgentLaunchOptions(agentPickerEntries, agentOptions, query, terminalPending),
    [agentOptions, agentPickerEntries, query, terminalPending, terminalQueryMode]
  )

  const matchingCustomTerminalOptions = useMemo(() => {
    if (terminalQueryMode) {
      return EMPTY_CUSTOM_TERMINAL_OPTIONS
    }
    const matched = filterCustomTerminalAgentMenuOptions(customTerminalAgentOptions, query)
    return query.trim() ? matched : matched.slice(0, 5)
  }, [customTerminalAgentOptions, query, terminalQueryMode])

  const disabled = !onOpenEntry
  const hasQuery = query.trim().length > 0
  const parserStatus = useListedDomainParserReady()
  const domainReadiness = recomputeOn([parserStatus], () =>
    !terminalQueryMode && hasQuery ? getHostClassificationReadiness(query.trim()) : 'ready'
  )
  const activeOptions: ActiveOption[] = [
    ...tabResults.map((option) => ({ kind: 'tab' as const, option })),
    ...matchingMenuOptions.map((option) => ({ kind: 'menu' as const, option })),
    ...matchingAgentOptions.map((option) => ({ kind: 'agent' as const, option })),
    ...matchingCustomTerminalOptions.map((option) => ({
      kind: 'custom-terminal-agent' as const,
      option
    })),
    ...placeHistoryRowsInEntryOptions(options, historyRows)
  ]
  const {
    activeSelectedIndex: rankedIndex,
    selectedActiveOption,
    blockedOnlyByDomainParser
  } = useNetworkSafeTabEntrySelection({
    activeOptions,
    fileIndexFailed: Boolean(fileList.loadError),
    fileIndexReady: !fileList.loading && !fileList.loadError,
    forcedSearch: forcedSearch.forced,
    menuOpen,
    pinnedOptionId,
    query
  })
  const needsChoice =
    refused && (!selectedActiveOption || pinnedOptionId !== getActiveOptionId(selectedActiveOption))
  const activeSelectedIndex = needsChoice ? null : rankedIndex
  const statusOption = options.find(
    (option) => option.classification.kind === 'empty' || option.classification.kind === 'blocked'
  )
  const statusMessage =
    statusOption != null &&
    (statusOption.classification.kind === 'empty' || statusOption.classification.kind === 'blocked')
      ? statusOption.classification.message
      : getTabEntryOmniboxPlaceholder(t)

  const submitOption = (option?: ActiveOption, clicked = false) => {
    if (disabled || pending || (needsChoice && !clicked)) {
      return false
    }
    const selectedOption = option ?? selectedActiveOption ?? null
    if (!selectedOption) {
      if (!hasQuery && onOpenDefaultTerminal) {
        onOpenDefaultTerminal()
        onDidOpenEntry?.()
        return
      }
      // Retain Enter intent scoped to this menu, workspace, and unchanged query whenever parser readiness alone blocks the ranked action.
      if (!option && blockedOnlyByDomainParser && !fileList.loading && !fileList.loadError) {
        setError(null)
        domainSubmit.queueDomainSubmit()
        return
      }
      if (activeOptions.length > 0) {
        setSelectionGuidance(getTabEntryChooseActionMessage())
        return
      }
      // Empty/loading status is transient guidance rather than an error; never bypass network ranking while loading.
      if (
        statusOption?.classification.kind !== 'empty' &&
        statusOption?.id !== 'loading' &&
        statusOption?.id !== 'domain-loading' &&
        statusOption?.id !== 'domain-lookup-failed'
      ) {
        setError(statusMessage)
      }
      return
    }
    domainSubmit.cancelDomainSubmit()
    if (selectedOption.kind === 'tab') {
      const outcome = activateOpenTabSearchResult(selectedOption.option)
      if (outcome.status === 'blocked') {
        return
      }
      if (outcome.status === 'failed') {
        setSwitchError(outcome.message)
        return
      }
      if (outcome.focus) {
        onQueueSwitchFocus?.(outcome.focus)
      }
      onDidOpenEntry?.()
      return
    }
    if (selectedOption.kind === 'menu') {
      onSelectMenuOption?.(selectedOption.option)
      onDidOpenEntry?.()
      return
    }
    if (selectedOption.kind === 'agent') {
      if (tabAgentLaunchOptionDisabled(selectedOption.option)) {
        return false
      }
      const accepted = onLaunchAgentOption
        ? onLaunchAgentOption(selectedOption.option)
        : onLaunchAgent?.(selectedOption.option.agent)
      if (accepted !== false) {
        onDidOpenEntry?.()
      }
      return accepted
    }
    if (selectedOption.kind === 'custom-terminal-agent') {
      if (terminalPending) {
        return false
      }
      onLaunchCustomTerminalAgent?.(selectedOption.option)
      onDidOpenEntry?.()
      return
    }
    // Route history through typed-URL navigation to preserve workspace targeting and SSH resolution.
    const classification: TabEntryActionClassification =
      selectedOption.kind === 'history'
        ? { kind: 'explicit-url', url: selectedOption.option.entry.url }
        : selectedOption.option.classification
    const explicitSelection = clicked || pinnedOptionId === getActiveOptionId(selectedOption)
    setPending(true)
    setError(null)
    const submissionId = ++submissionIdRef.current
    const isCurrent = () => submissionIdRef.current === submissionId
    const target = { query, worktreeId, groupId, fileList }
    void onOpenEntry?.({ ...target, classification, explicitSelection, isCurrent })
      .then(() => {
        if (isCurrent()) {
          onDidOpenEntry?.()
        }
      })
      .catch((caught) => {
        if (!isCurrent()) {
          return
        }
        if (caught instanceof TabEntrySelectionRequired) {
          setSelectionGuidance(caught)
        } else {
          setError(readIpcErrorDetail(caught) ?? String(caught))
        }
      })
      .finally(() => {
        if (isCurrent()) {
          setPending(false)
        }
      })
  }

  const domainSubmit = useTabCreateEntryDomainSubmit({
    menuOpen,
    disabled,
    pending,
    query,
    worktreeId,
    domainReadiness,
    fileListLoading: fileList.loading,
    selectedActiveOption,
    activeOptionsCount: activeOptions.length,
    statusOption,
    statusMessage,
    onSubmitOption: submitOption,
    onError: setError,
    onSelectionGuidance: setSelectionGuidance
  })

  const hasStatusRows = Boolean(
    error || switchError || selectionGuidance || (activeOptions.length > 0 && statusOption)
  )
  const hasResultRows = !error && (activeOptions.length > 0 || hasQuery)

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submitOption()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (activeOptions.length > 0) {
            event.preventDefault()
            event.stopPropagation()
            const delta = event.key === 'ArrowDown' ? 1 : -1
            const nextIndex =
              activeSelectedIndex === null
                ? event.key === 'ArrowDown'
                  ? 0
                  : activeOptions.length - 1
                : (activeSelectedIndex + delta + activeOptions.length) % activeOptions.length
            setPinnedOptionId(getActiveOptionId(activeOptions[nextIndex]))
            domainSubmit.cancelDomainSubmit()
            setSelectionGuidance(null)
            return
          }
          // With no search results, transfer arrow navigation to static Radix items so the input cannot trap focus.
          if (
            focusTabEntryMenuItemAtEdge(
              event.currentTarget,
              event.key === 'ArrowDown' ? 'first' : 'last'
            )
          ) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
        }
        if (event.key !== 'Escape') {
          event.stopPropagation()
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="tab-entry-omnibox relative -mx-1 -mt-1 flex items-center px-3 text-xs text-foreground">
        <Input
          ref={inputRef}
          value={query}
          onBlur={domainSubmit.cancelDomainSubmit}
          onChange={(event) => {
            const nextQuery = event.target.value
            // Publish query changes in the typing event instead of waiting for a post-commit effect.
            setQuery(nextQuery)
            onQueryChange?.(nextQuery)
            setPinnedOptionId(null)
            domainSubmit.cancelDomainSubmit()
            setError(null)
            setSwitchError(null)
            setSelectionGuidance(null)
          }}
          // Keep pending input focus with readOnly; disabling it breaks arrow/Escape navigation.
          disabled={disabled}
          readOnly={pending}
          aria-busy={pending || domainSubmit.isWaitingForDomain || undefined}
          role="combobox"
          aria-expanded={!error && activeOptions.length > 0}
          aria-controls={!error && activeOptions.length > 0 ? RESULT_LISTBOX_ID : undefined}
          aria-autocomplete="list"
          aria-activedescendant={
            activeSelectedIndex !== null && !error
              ? resultOptionDomId(activeSelectedIndex)
              : undefined
          }
          aria-label={getTabEntryOmniboxPlaceholder(t)}
          aria-invalid={error ? true : undefined}
          aria-errormessage={error ? 'tab-create-entry-error' : undefined}
          placeholder={getTabEntryOmniboxPlaceholder(t)}
          className="h-9 rounded-none border-0 bg-transparent px-0 text-xs font-normal text-foreground shadow-none placeholder:font-normal placeholder:text-muted-foreground focus-visible:border-0 focus-visible:ring-0 aria-invalid:border-0 aria-invalid:ring-0 md:text-xs dark:bg-transparent"
        />
      </div>
      <TabBarCreateEntryResults
        error={error}
        switchError={switchError}
        selectionGuidance={selectionGuidance}
        hasStatusRows={hasStatusRows}
        hasResultRows={hasResultRows}
        activeOptions={activeOptions}
        activeSelectedIndex={activeSelectedIndex}
        statusOption={statusOption}
        statusMessage={statusMessage}
        fileListLoading={fileList.loading}
        setupSubmenu={setupSubmenu}
        terminalPending={terminalPending}
        disabled={disabled}
        pending={pending}
        onClearSelectionGuidance={() => setSelectionGuidance(null)}
        onSubmitOption={(item) => submitOption(item, true)}
      />
    </form>
  )
}
