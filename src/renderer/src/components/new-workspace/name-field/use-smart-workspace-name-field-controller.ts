import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  getActiveWorkspaceEmojiShortcode,
  replaceCompletedWorkspaceEmojiShortcode,
  searchWorkspaceEmojiShortcodes,
  type WorkspaceEmojiReplacement
} from '@/lib/workspace/display/workspace-emoji-shortcodes'
import {
  isWorkspaceEmojiShortcodeDatasetLoaded,
  loadWorkspaceEmojiShortcodeDataset,
  useWorkspaceEmojiShortcodeDataset
} from '@/lib/workspace/display/workspace-emoji-shortcode-dataset'
import { useCompleteShortcodesOnLoad } from '@/components/workspace-emoji/emoji-replacement-input'
import type { StandardEmojiShortcodeEntry } from '#shared/text/emoji-shortcode-catalog'
import type { SmartWorkspaceNameFieldProps } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import { useWorkItemSourceSearch } from '../source-search/use-work-item-source-search'
import { useSmartWorkspaceFieldFocusControls } from './use-smart-workspace-field-focus-controls'
import { useCompletedNameValue, useJiraUrlAutoSelect } from './use-jira-url-auto-select'
import { useSmartWorkspaceNameFieldActions } from './use-smart-workspace-name-field-actions'
import { getSmartWorkspaceNameFieldCopy } from './smart-workspace-name-field-copy'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { relayedWslHostOf } from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { taskSourceRelayedWslHost } from '#shared/work-items/task-source-relayed-wsl-host'

export function useSmartWorkspaceNameFieldController(props: SmartWorkspaceNameFieldProps) {
  const t = useTranslate()
  const resultsListRef = useRef<HTMLDivElement>(null)
  const showResultsLoadingRef = useRef<() => void>(null)
  const resultsRetryRef = useRef<HTMLButtonElement>(null)
  // Choosing another tab ends the question; the next Create asks anew.
  const [endedNumberChoice, setEndedNumberChoice] = useState(props.githubNumberChoice)
  const githubNumberChoice =
    props.githubNumberChoice === endedNumberChoice ? null : props.githubNumberChoice
  const search = useWorkItemSourceSearch({
    ...props,
    githubNumberChoice,
    defaultLinearWorkspaceId: 'all',
    typedTextEnabled: !props.findsSources,
    sourceSelected: props.selectedSource !== null,
    listsBranches: props.findsSources,
    gitlabEnabled: Boolean(props.onGitLabItemSelect),
    giteaEnabled: Boolean(props.onGiteaItemSelect)
  })
  const focus = useSmartWorkspaceFieldFocusControls({
    props: {
      selectedSource: props.selectedSource,
      inputRef: props.inputRef,
      githubNumberChoice,
      disabled: search.disabled,
      focusAfterPick: props.startPage && props.onPlainEnter
    },
    state: search
  })
  const {
    value,
    selectedSource,
    disabled = false,
    onActiveSourceModeChange,
    pendingEmojiShortcodes,
    onClearSelectedSource
  } = props
  const { mode: sourceMode } = search
  // Why: the composer's value handler changes identity per keystroke; a stable wrapper lets the memoized emoji button skip re-renders.
  const handleEmojiPickerValueChange = useLatestHandler((nextValue: string) => {
    pendingEmojiShortcodes.edit(nextValue)
    props.onValueChange(nextValue)
  })
  const { emojiCursor, emojiCommandValue, localInputRef } = focus
  const activeEmojiShortcode = useMemo(
    () => getActiveWorkspaceEmojiShortcode(value, emojiCursor),
    [emojiCursor, value]
  )
  const emojiDatasetReady = useWorkspaceEmojiShortcodeDataset(!disabled)
  const emojiSuggestions: StandardEmojiShortcodeEntry[] = useMemo(
    () =>
      activeEmojiShortcode && emojiDatasetReady
        ? searchWorkspaceEmojiShortcodes(activeEmojiShortcode.query)
        : [],
    [activeEmojiShortcode, emojiDatasetReady]
  )
  const emojiMenuOpen =
    !disabled &&
    selectedSource === null &&
    activeEmojiShortcode !== null &&
    emojiSuggestions.length > 0
  const resolvedEmojiCommandValue = emojiSuggestions.some(
    (suggestion) => `emoji:${suggestion.shortcode}` === emojiCommandValue
  )
    ? emojiCommandValue
    : emojiSuggestions[0]
      ? `emoji:${emojiSuggestions[0].shortcode}`
      : ''
  const selectedEmojiSuggestion =
    emojiSuggestions.find(
      (suggestion) => `emoji:${suggestion.shortcode}` === resolvedEmojiCommandValue
    ) ?? null
  useEffect(() => {
    onActiveSourceModeChange?.(sourceMode)
  }, [sourceMode, onActiveSourceModeChange])
  const handleModeChange = (mode: typeof search.mode): void => {
    if (selectedSource !== null) {
      onClearSelectedSource()
    }
    setEndedNumberChoice(props.githubNumberChoice)
    search.setMode(mode)
    if (!search.disabled && mode !== 'text') {
      focus.openSourcePopover(mode)
    } else {
      focus.setOpen(false)
    }
    focus.cancelLocalInputFocusFrame()
    focus.localInputFocusFrameRef.current = requestAnimationFrame(() => {
      focus.localInputFocusFrameRef.current = null
      focus.localInputRef.current?.focus({ preventScroll: true })
    })
  }
  const { completedValue, handleInputValueChange, completeCurrentValue } = useCompletedNameValue(
    value,
    props.onValueChange
  )
  const foundation = {
    ...props,
    githubNumberChoice,
    ...search,
    ...focus,
    completeCurrentValue,
    allowCrossRepoProjectAdd: props.allowCrossRepoProjectAdd ?? true
  }
  const actions = useSmartWorkspaceNameFieldActions(foundation, { ...search, activeEmojiShortcode })
  const { applyEmojiReplacement } = actions
  useCompleteShortcodesOnLoad({
    applyReplacement: applyEmojiReplacement,
    datasetReady: emojiDatasetReady,
    inputRef: localInputRef,
    pendingShortcodes: pendingEmojiShortcodes,
    value
  })
  const completeEmojiShortcode = useCallback(
    (nextValue: string, nextCursor: number | null): WorkspaceEmojiReplacement | null => {
      if (!isWorkspaceEmojiShortcodeDatasetLoaded()) {
        void loadWorkspaceEmojiShortcodeDataset()
      }
      pendingEmojiShortcodes.edit(nextValue, nextCursor, localInputRef.current?.selectionEnd)
      return replaceCompletedWorkspaceEmojiShortcode(nextValue, nextCursor)
    },
    [localInputRef, pendingEmojiShortcodes]
  )
  useJiraUrlAutoSelect({
    value,
    completedValue,
    search,
    focus,
    handleSelect: actions.handleSelect
  })
  const copy = getSmartWorkspaceNameFieldCopy(
    {
      ...search,
      disabledPlaceholder: props.disabledPlaceholder,
      shortHint: props.startPage !== undefined,
      searchHint: props.findsSources
    },
    t
  )
  // The start page's own hint already says what to type, so an empty list would only cover the task.
  const nothingToList =
    props.startPage !== undefined && value.trim() === '' && search.rows.length === 0
  const jiraRelayedWslMachine = useJiraRelayedWslMachine(props.jiraSourceContext)
  return {
    ...foundation,
    resultsListRef,
    showResultsLoadingRef,
    resultsRetryRef,
    jiraRelayedWslMachine,
    ...actions,
    ...copy,
    handleModeChange,
    handleInputValueChange,
    handleEmojiPickerValueChange,
    completeEmojiShortcode,
    activeEmojiShortcode,
    emojiSuggestions,
    emojiMenuOpen,
    resolvedEmojiCommandValue,
    selectedEmojiSuggestion,
    open:
      focus.open &&
      !nothingToList &&
      !search.crossRepoPrompt &&
      !search.disabled &&
      search.mode !== 'text'
  }
}
/** The machine whose Orca connects Jira for a source on a relayed WSL host; null for any other. */
function useJiraRelayedWslMachine(
  context: SmartWorkspaceNameFieldProps['jiraSourceContext']
): string | null {
  const relayed = taskSourceRelayedWslHost(context)
  const savedName = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    relayed
      ? runtimeEnvironmentById(runtimeEnvironments, relayed.pairedEnvironmentId)?.name.trim()
      : undefined
  )
  if (!relayed) {
    return null
  }
  return savedName || relayedWslHostOf(context?.hostId)?.pairedName || relayed.pairedEnvironmentId
}

export type SmartWorkspaceNameFieldController = ReturnType<
  typeof useSmartWorkspaceNameFieldController
>
