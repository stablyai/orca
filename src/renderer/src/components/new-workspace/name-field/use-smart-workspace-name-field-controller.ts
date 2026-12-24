import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  completeWorkspaceEmojiShortcodesTypedBeforeLoad,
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
import type { StandardEmojiShortcodeEntry } from '../../../../../shared/text/emoji-shortcode-catalog'
import type { SmartWorkspaceNameFieldProps } from './smart-workspace-name-field-model'
import { useWorkItemSourceSearch } from '../source-search/use-work-item-source-search'
import { useSmartWorkspaceFieldFocusControls } from './use-smart-workspace-field-focus-controls'
import { useCompletedNameValue, useJiraUrlAutoSelect } from './use-jira-url-auto-select'
import { useSmartWorkspaceNameFieldActions } from './use-smart-workspace-name-field-actions'
import { getSmartWorkspaceNameFieldCopy } from './smart-workspace-name-field-copy'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { relayedWslHostOf } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { taskSourceRelayedWslHost } from '../../../../../shared/work-items/task-source-relayed-wsl-host'

export function useSmartWorkspaceNameFieldController(props: SmartWorkspaceNameFieldProps) {
  const t = useTranslate()
  const resultsListRef = useRef<HTMLDivElement>(null)
  const showResultsLoadingRef = useRef<() => void>(null)
  const resultsRetryRef = useRef<HTMLButtonElement>(null)
  const search = useWorkItemSourceSearch({
    ...props,
    defaultLinearWorkspaceId: 'all',
    typedTextEnabled: true,
    sourceSelected: props.selectedSource !== null,
    gitlabEnabled: Boolean(props.onGitLabItemSelect)
  })
  const focus = useSmartWorkspaceFieldFocusControls({
    props: {
      selectedSource: props.selectedSource,
      inputRef: props.inputRef,
      disabled: search.disabled
    },
    state: search
  })
  const {
    value,
    selectedSource,
    disabled = false,
    onActiveSourceModeChange,
    onClearSelectedSource
  } = props
  const { mode: sourceMode } = search
  // Why: the composer's value handler changes identity per keystroke; a stable wrapper lets the memoized emoji button skip re-renders.
  const handleEmojiPickerValueChange = useLatestHandler(props.onValueChange)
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
    ...search,
    ...focus,
    completeCurrentValue,
    allowCrossRepoProjectAdd: props.allowCrossRepoProjectAdd ?? true
  }
  const actions = useSmartWorkspaceNameFieldActions(foundation, { ...search, activeEmojiShortcode })
  const { applyEmojiReplacement } = actions
  // An edit made before the dataset resolved skipped completion; re-run it once when the dataset lands.
  const skippedEmojiCompletionRef = useRef(false)
  const completeEmojiShortcode = useCallback(
    (nextValue: string, nextCursor: number | null): WorkspaceEmojiReplacement | null => {
      if (!isWorkspaceEmojiShortcodeDatasetLoaded()) {
        skippedEmojiCompletionRef.current = true
        void loadWorkspaceEmojiShortcodeDataset()
      }
      return replaceCompletedWorkspaceEmojiShortcode(nextValue, nextCursor)
    },
    []
  )
  useEffect(() => {
    if (!emojiDatasetReady || !skippedEmojiCompletionRef.current) {
      return
    }
    skippedEmojiCompletionRef.current = false
    const completedEmoji = completeWorkspaceEmojiShortcodesTypedBeforeLoad(value, emojiCursor)
    if (completedEmoji) {
      // The dataset can land after the user moved on; do not pull focus back.
      applyEmojiReplacement(completedEmoji, document.activeElement === localInputRef.current)
    }
  }, [applyEmojiReplacement, emojiCursor, emojiDatasetReady, localInputRef, value])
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
      disabledPlaceholder: props.disabledPlaceholder
    },
    t
  )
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
    open: focus.open && !search.crossRepoPrompt && !search.disabled && search.mode !== 'text'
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
