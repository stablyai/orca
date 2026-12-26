import { isAgentSettingsRowId } from '../agents/agent-settings-navigation'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { useIsNarrowerThan } from '../../rail-page/use-is-narrower-than'
import { useAppStore } from '../../../store/index'
import { translate } from '@/i18n/i18n'
import { mergeFontSuggestions } from '../appearance/fonts/font-suggestions'
import {
  listInstalledFontFamilies,
  setInstalledFontsUnavailable
} from '../appearance/fonts/installed-font-list'
import type { SettingsStoreModel } from './use-settings-store-model'
import { registerSettingsLeaveGuard, type SettingsDiscardMode } from './settings-leave-guard'
import type { SettingsDeepLinkTargetWatch } from '../navigation/settings-deep-link-target-watcher'
import {
  applySettingsTargetHighlightBleed,
  clearSettingsTargetHighlightBleed,
  resolveSettingsHighlightElement,
  SETTINGS_TARGET_HIGHLIGHT_CLASS_NAME
} from '../section-layout/settings-target-highlight'
import {
  cancelPendingSettingsDeepLinkTargetWatch,
  cancelPendingSettingsSubsectionScrollFrame,
  getSettingsScrollTarget,
  readSourceControlAiSettings,
  scrollSubsectionIntoView,
  SETTINGS_TARGET_HIGHLIGHT_MS
} from '../navigation/settings-navigation-foundations'
import { cancelPendingSettingsTargetFocus } from '../navigation/settings-target-focus'

const RESOLVED_WRITE_QUEUE = Promise.resolve()

export type SettingsInteractionModel = Pick<
  SettingsStoreModel,
  | 'activeSectionId'
  | 'closeSettingsPage'
  | 'confirm'
  | 'hasUnsavedBranchPromptChanges'
  | 'hasUnsavedChatPromptChanges'
  | 'hasUnsavedCommitPromptChanges'
  | 'highlightedSettingsTarget'
  | 'setFontSuggestions'
  | 'setHasUnsavedBranchPromptChanges'
  | 'setHasUnsavedChatPromptChanges'
  | 'setHasUnsavedCommitPromptChanges'
  | 'setHighlightedSettingsTarget'
  | 'setSettingsSearchQuery'
  | 'setSourceControlAiPromptDiscardSignal'
  | 'settings'
  | 'updateSettingsOrThrow'
>

const SETTINGS_REVEAL_SETTLE_MS = 250

function isFullyVisibleIn(target: HTMLElement, container: HTMLElement): boolean {
  const targetRect = target.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  return targetRect.top >= containerRect.top && targetRect.bottom <= containerRect.bottom
}

export function useSettingsInteractionController(model: SettingsInteractionModel) {
  const {
    activeSectionId,
    closeSettingsPage,
    confirm,
    hasUnsavedBranchPromptChanges,
    hasUnsavedChatPromptChanges,
    hasUnsavedCommitPromptChanges,
    highlightedSettingsTarget,
    setFontSuggestions,
    setHasUnsavedBranchPromptChanges,
    setHasUnsavedChatPromptChanges,
    setHasUnsavedCommitPromptChanges,
    setHighlightedSettingsTarget,
    setSettingsSearchQuery,
    setSourceControlAiPromptDiscardSignal,
    settings,
    updateSettingsOrThrow
  } = model
  const rootRef = useRef<HTMLDivElement>(null)
  const compact = useIsNarrowerThan(rootRef, 816)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const browseButtonRef = useRef<HTMLButtonElement>(null)
  if (navigationOpen && !compact) {
    setNavigationOpen(false)
  }
  const contentScrollRef = useRef<HTMLDivElement | null>(null)
  // Windowed lists need a render when the scroller attaches.
  const [contentScrollElement, setContentScrollElement] = useState<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const installedFontsLoadedRef = useRef(false)
  const installedFontsLoadPromiseRef = useRef<Promise<void> | null>(null)
  const settingsMountedRef = useRef(true)
  // The reopened section stays pending because a remote group's appears only after its host answers.
  const pendingNavSectionRef = useRef<string | null>(activeSectionId)
  const pendingScrollTargetRef = useRef<string | null>(activeSectionId)
  const pendingSubsectionScrollFrameRef = useRef<number | null>(null)
  const pendingScrollTargetWatchRef = useRef<SettingsDeepLinkTargetWatch | null>(null)
  // A deep link that asked for focus: the subsection id, until its reveal starts the focus watch.
  const pendingFocusTargetRef = useRef<string | null>(null)
  const pendingFocusWatchRef = useRef<SettingsDeepLinkTargetWatch | null>(null)
  const repoHooksRequestSeqRef = useRef(0)
  const shortcutsEscapeConfirmUntilRef = useRef(0)
  const sourceControlAiWriteQueueRef = useRef<Promise<void>>(RESOLVED_WRITE_QUEUE)

  const hasUnsavedSourceControlAiPromptChanges =
    hasUnsavedCommitPromptChanges || hasUnsavedBranchPromptChanges || hasUnsavedChatPromptChanges
  // The once-registered close guard reads current dirty state through a ref.
  const hasUnsavedSourceControlAiPromptChangesRef = useRef(hasUnsavedSourceControlAiPromptChanges)
  hasUnsavedSourceControlAiPromptChangesRef.current = hasUnsavedSourceControlAiPromptChanges

  const writeSourceControlAiSettingsOrThrow = useCallback(
    (patch: SourceControlAiSettingsPatch): Promise<void> => {
      const next = sourceControlAiWriteQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          const latestSettings = useAppStore.getState().settings ?? settings
          if (!latestSettings) {
            return
          }

          const latestConfig = readSourceControlAiSettings(latestSettings)
          const resolvedPatch = typeof patch === 'function' ? patch(latestConfig) : patch
          await updateSettingsOrThrow({ sourceControlAi: { ...latestConfig, ...resolvedPatch } })
        })
      sourceControlAiWriteQueueRef.current = next
      return next
    },
    [settings, updateSettingsOrThrow]
  )

  const writeSourceControlAiSettings = useCallback(
    (patch: SourceControlAiSettingsPatch): Promise<void> =>
      writeSourceControlAiSettingsOrThrow(patch).catch((error: unknown) => {
        console.error('Failed to update settings:', error)
      }),
    [writeSourceControlAiSettingsOrThrow]
  )

  const setSettingsRootNode = useCallback(
    (node: HTMLDivElement | null): void => {
      rootRef.current = node
      if (node) {
        return
      }
      // Clear transient search on close so later visits do not inherit hidden sections.
      setSettingsSearchQuery('')
    },
    [setSettingsSearchQuery]
  )

  const setContentScrollNode = useCallback((node: HTMLDivElement | null): void => {
    contentScrollRef.current = node
    setContentScrollElement(node)
    if (node !== null) {
      return
    }
    // Cancel pending subsection jumps so stale frames cannot run after close.
    cancelPendingSettingsSubsectionScrollFrame(pendingSubsectionScrollFrameRef)
    cancelPendingSettingsDeepLinkTargetWatch(pendingScrollTargetWatchRef)
    cancelPendingSettingsTargetFocus({ pendingFocusTargetRef, pendingFocusWatchRef })
  }, [])

  // A section still waiting for its host outranks the fallback shown meanwhile.
  const rememberSection = useEffectEvent(() =>
    useAppStore.getState().setLastSettingsSectionId(pendingNavSectionRef.current ?? activeSectionId)
  )
  useEffect(() => () => rememberSection(), [])

  useEffect(() => {
    // StrictMode replays mount effects; font requests may still commit while mounted.
    settingsMountedRef.current = true
    return () => {
      settingsMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!highlightedSettingsTarget) {
      return
    }
    const timeout = window.setTimeout(
      () => setHighlightedSettingsTarget(null),
      SETTINGS_TARGET_HIGHLIGHT_MS
    )
    return () => window.clearTimeout(timeout)
  }, [highlightedSettingsTarget, setHighlightedSettingsTarget])

  useEffect(() => {
    const targetId = highlightedSettingsTarget?.id
    if (!targetId) {
      return
    }
    const target = getSettingsScrollTarget(targetId, contentScrollRef.current)
    if (!target) {
      return
    }
    // The one owner of the highlight, on the element the jump scrolled to (or its card).
    const highlighted = resolveSettingsHighlightElement(target)
    highlighted.classList.add(SETTINGS_TARGET_HIGHLIGHT_CLASS_NAME)
    applySettingsTargetHighlightBleed(highlighted)
    // A section the jump just revealed grows over ~200ms; re-scroll once if the row is still cut off.
    const settle = isAgentSettingsRowId(targetId)
      ? undefined
      : window.setTimeout(() => {
          const container = contentScrollRef.current
          if (container && !isFullyVisibleIn(target, container)) {
            scrollSubsectionIntoView(targetId, container)
          }
          applySettingsTargetHighlightBleed(highlighted)
        }, SETTINGS_REVEAL_SETTLE_MS)
    return () => {
      if (settle !== undefined) {
        window.clearTimeout(settle)
      }
      clearSettingsTargetHighlightBleed(highlighted)
      highlighted.classList.remove(SETTINGS_TARGET_HIGHLIGHT_CLASS_NAME)
    }
  }, [highlightedSettingsTarget])

  const requestFontSuggestions = useCallback((): void => {
    if (installedFontsLoadedRef.current || installedFontsLoadPromiseRef.current) {
      return
    }

    installedFontsLoadPromiseRef.current = listInstalledFontFamilies()
      .then((fonts) => {
        if (!settingsMountedRef.current) {
          return
        }
        // Latch empty results too so an unreadable font list is not re-requested on every focus.
        installedFontsLoadedRef.current = true
        setInstalledFontsUnavailable(fonts.length === 0)
        if (fonts.length > 0) {
          setFontSuggestions((prev) => mergeFontSuggestions(fonts, prev))
        }
      })
      .catch(() => setInstalledFontsUnavailable(true))
      .finally(() => {
        installedFontsLoadPromiseRef.current = null
      })
  }, [setFontSuggestions])

  // Ask without clearing drafts because a later close guard may still veto.
  const promptDiscardSourceControlAiPromptChanges = useCallback(
    (signal?: AbortSignal): Promise<boolean> => {
      return confirm({
        signal,
        title: translate(
          'auto.components.settings.Settings.17bdee4ff1',
          'Discard unsaved AI settings?'
        ),
        description: translate(
          'auto.components.settings.Settings.43b68e10f0',
          'You have unsaved AI settings. Leaving will discard them.'
        ),
        confirmLabel: translate('auto.components.settings.Settings.65358016ea', 'Discard'),
        confirmVariant: 'destructive'
      })
    },
    [confirm]
  )

  const confirmDiscardSourceControlAiPromptChanges = useCallback(
    async (
      signal?: AbortSignal,
      discard: SettingsDiscardMode = 'on-approval'
    ): Promise<boolean> => {
      if (!hasUnsavedSourceControlAiPromptChanges) {
        return true
      }
      const shouldDiscard = await promptDiscardSourceControlAiPromptChanges(signal)
      if (shouldDiscard && discard === 'on-approval') {
        setSourceControlAiPromptDiscardSignal((signal) => signal + 1)
        setHasUnsavedCommitPromptChanges(false)
        setHasUnsavedBranchPromptChanges(false)
        setHasUnsavedChatPromptChanges(false)
      }
      return shouldDiscard
    },
    [
      promptDiscardSourceControlAiPromptChanges,
      hasUnsavedSourceControlAiPromptChanges,
      setSourceControlAiPromptDiscardSignal,
      setHasUnsavedCommitPromptChanges,
      setHasUnsavedBranchPromptChanges,
      setHasUnsavedChatPromptChanges
    ]
  )

  // Lets rail navigation outside Settings ask the same discard question before leaving: one registration per
  // mount, always calling the latest committed check so drafts dirtied after mount are still asked about.
  const latestConfirmLeaveRef = useRef(confirmDiscardSourceControlAiPromptChanges)
  useLayoutEffect(() => {
    latestConfirmLeaveRef.current = confirmDiscardSourceControlAiPromptChanges
  })
  useLayoutEffect(
    () =>
      registerSettingsLeaveGuard((signal, discard) =>
        latestConfirmLeaveRef.current(signal, discard)
      ),
    []
  )

  const closeSettingsPageWithPromptGuard = useCallback(async (): Promise<void> => {
    if (!(await confirmDiscardSourceControlAiPromptChanges())) {
      return
    }
    closeSettingsPage()
  }, [closeSettingsPage, confirmDiscardSourceControlAiPromptChanges])

  return {
    compact,
    navigationOpen,
    setNavigationOpen,
    browseButtonRef,
    contentScrollRef,
    contentScrollElement,
    searchInputRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingSubsectionScrollFrameRef,
    pendingScrollTargetWatchRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef,
    repoHooksRequestSeqRef,
    shortcutsEscapeConfirmUntilRef,
    hasUnsavedSourceControlAiPromptChanges,
    hasUnsavedSourceControlAiPromptChangesRef,
    writeSourceControlAiSettings,
    writeSourceControlAiSettingsOrThrow,
    setSettingsRootNode,
    setContentScrollNode,
    requestFontSuggestions,
    promptDiscardSourceControlAiPromptChanges,
    confirmDiscardSourceControlAiPromptChanges,
    closeSettingsPageWithPromptGuard
  }
}

export type SettingsInteractionController = ReturnType<typeof useSettingsInteractionController>
