import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { subscribeOverlayCloses } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import {
  AppStateViewContext,
  createPausedAppStateView
} from '@/store/retained-views/app-state-view'
import { appStoreActions } from '@/store/actions'
import {
  selectStartPageShown,
  shownStartPage,
  startPageDraftScope,
  type StartPageDraft,
  type StartPageState
} from '@/store/slices/ui/start-page-state'
import { useAppStoreEntry, useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import type { TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import { NewWorkspaceComposerBody } from './NewWorkspaceComposerBody'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  selectNativeChatAppearanceSettings,
  useNativeChatAppearanceStyle
} from '../native-chat/appearance/native-chat-appearance-style'
import { useShallow } from '@/store/shallow'
import { PaneCard } from '../tab-group/panel/PaneCard'
import { RetainedPaneHost } from '../tab-group/retained-pane/RetainedPaneHost'
import {
  closeStartPage,
  returnFocusToFrontPane,
  routeStartPageKey,
  routeStartPageMenuPaste
} from './start-page-focus'
import { focusStartPageField } from '@/lib/workspace/creation/start-page-field-focus'
import { settleStartPage } from './start-page-drafts'
import { withoutRemovedProject } from './start-page-resume'
import { START_PAGE_FRAME_ID, StartPageFrame } from './StartPageFrame'
import type { StartPageTaskBoxProps } from '@/lib/workspace/creation/start-page-composer-props'
import { StartPageTaskBox } from './StartPageTaskBox'
import { registerDictationInputOwner } from '../dictation/dictation-insertion-target'
import { LandingSetupIssues } from '../onboarding/landing/LandingSetupIssues'
import { useGroupIdBehindStartPage } from '@/lib/workspace/creation/use-start-page-group'

type StartPageProps = {
  page: StartPageState
  /** The page left last stays mounted, so going back to it is instant; older ones rest. */
  rests: boolean
  /** Nothing is open behind the page, so it says what the setup lacks, as the empty screen does. */
  showsSetupIssues: boolean
  reserveCollapsedSidebarHeaderSpace: boolean
}

/** Keep the editor and in-flight submissions alive without observing background store changes. */
export default function StartPage(props: StartPageProps): React.JSX.Element {
  const [paused] = useState(createPausedAppStateView)
  return (
    <AppStateViewContext.Provider value={props.page.shown ? null : paused}>
      <StartPageContent {...props} />
    </AppStateViewContext.Provider>
  )
}

function StartPageContent({
  page,
  rests,
  showsSetupIssues,
  reserveCollapsedSidebarHeaderSpace
}: StartPageProps): React.JSX.Element {
  const { id, shown, opened, projectStart, handingOver = false } = page
  const threadListOnly = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && showsThreadListOnly(settings)
  )
  const appearance = useNativeChatAppearanceStyle(
    useAppStoreKey('settings', useShallow(selectNativeChatAppearanceSettings))
  )
  const root = useRef<HTMLDivElement>(null)
  const focused = useRef<EventTarget | null>(null)
  const worktreeId = useAppStoreKeyWhen(shown, 'activeWorktreeId', (id) => id, null)
  const groupIdBehind = useGroupIdBehindStartPage(shown)
  useEffect(() => (shown ? returnFocusToFrontPane : undefined), [shown])
  useLeaveOnEscape(root, shown)
  useLeaveForNewFrontTab(focused, worktreeId, groupIdBehind)

  const draftScopeKey = startPageDraftScope(page)
  // Once the form is done, what it started goes on without the page.
  const submitted = useRef<NativeChatComposerDraft | null>(null)
  const doneAt = useRef(0)
  const close = useCallback(
    (outcome: ComposerSubmitOutcome) => {
      doneAt.current = opened
      settleStartPage(id, outcome, submitted.current, draftScopeKey)
      if (outcome !== 'sending') {
        submitted.current = null
      }
    },
    [id, opened, draftScopeKey]
  )
  const markHandingOver = useCallback(
    (handingOver: boolean) => appStoreActions.markStartPageHandingOver(id, handingOver),
    [id]
  )
  // Without its form nothing would take the mark off.
  useEffect(() => () => markHandingOver(false), [markHandingOver])
  useEffect(() => {
    if (rests && !handingOver) {
      appStoreActions.restStartPage(id)
    }
  }, [rests, handingOver, id])
  const reportDraft = useCallback(
    (draft: StartPageDraft) => appStoreActions.reportStartPageDraft(id, draft),
    [id]
  )
  const taskBox = useMemo(
    () => ({
      draftScopeKey,
      projectStart,
      submitted,
      threadListOnly,
      render: (props: StartPageTaskBoxProps) => (
        <StartPageTaskBox {...props} draftScopeKey={draftScopeKey} />
      )
    }),
    [draftScopeKey, projectStart, threadListOnly]
  )
  const isGone = useCallback(
    () =>
      doneAt.current !== opened &&
      !useAppStore.getState().startPages.some((other) => other.id === id),
    [id, opened]
  )
  const isInFront = useCallback(() => {
    const state = useAppStore.getState()
    return selectStartPageShown(state) && shownStartPage(state.startPages)?.id === id
  }, [id])
  const [modalData] = useState(() => {
    const state = useAppStore.getState()
    return state.repoCatalogByHost[LOCAL_EXECUTION_HOST_ID]
      ? withoutRemovedProject(page.data, state.repos)
      : page.data
  })
  return (
    <>
      {shown ? (
        <StartPageFrame reserveCollapsedSidebarHeaderSpace={reserveCollapsedSidebarHeaderSpace} />
      ) : null}
      <RetainedPaneHost
        worktreeId={worktreeId ?? ''}
        groupId={START_PAGE_FRAME_ID}
        isVisible={shown}
      >
        <div
          ref={root}
          data-start-page=""
          hidden={!shown}
          // A press beside the form keeps the keyboard on the page.
          tabIndex={-1}
          // React sends it from the page's popovers and dialogs too, wherever they are drawn.
          onFocus={(event) => {
            focused.current = event.target
          }}
          onKeyDown={routeStartPageKey}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-none [&[hidden]]:hidden"
        >
          <NewWorkspaceComposerBody
            modalData={modalData}
            onClose={close}
            isSubmissionCancelled={isGone}
            isInFront={isInFront}
            onDraftChange={reportDraft}
            onBusyChange={markHandingOver}
            taskBox={taskBox}
            renderPage={(form) => (
              <PaneCard>
                <div
                  // The chat's own surface, so opening one from here changes nothing around the box.
                  style={appearance}
                  className={cn(
                    NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
                    appearance.colorScheme === 'dark'
                      ? 'nc-d'
                      : appearance.colorScheme === 'light'
                        ? 'nc-l'
                        : undefined,
                    'scrollbar-sleek flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-[clamp(1.5rem,10%,6rem)] py-6'
                  )}
                >
                  {/* The form hangs from here, so a longer task only grows it downward. */}
                  <div className="shrink basis-[30%]" />
                  {/* Moves alone, on every showing: the pane's surface behind it never flashes. */}
                  <div className="w-full max-w-[calc(var(--chat-content-max-width)*0.92)] shrink-0 animate-in duration-200 ease-out fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none">
                    {form}
                    {shown && showsSetupIssues ? (
                      <div className="@container mt-6 flex justify-center empty:hidden">
                        <LandingSetupIssues />
                      </div>
                    ) : null}
                  </div>
                </div>
              </PaneCard>
            )}
          />
          <StartPageFieldFocus root={root} shown={shown} opened={opened} />
        </div>
      </RetainedPaneHost>
    </>
  )
}

/** Mounts with the form, which RetainedPaneHost holds back in the web client until it has measured. */
function StartPageFieldFocus({
  root,
  shown,
  opened
}: {
  root: React.RefObject<HTMLElement | null>
  shown: boolean
  opened: number
}): null {
  const focusedOpening = useRef(0)
  useEffect(() => {
    const isNewOpening = focusedOpening.current !== opened
    focusedOpening.current = opened
    // Only New takes the keyboard from the floating panel, not the page coming back into sight.
    if (
      shown &&
      !hasVisibleOverlay() &&
      (isNewOpening || !document.activeElement?.closest('[data-floating-terminal-panel]'))
    ) {
      focusStartPageField(root.current)
    }
  }, [root, shown, opened])
  useEffect(
    () => (shown && root.current ? routeStartPageMenuPaste(root.current) : undefined),
    [root, shown]
  )
  useEffect(() => {
    const page = root.current
    return shown && page
      ? registerDictationInputOwner(page, {
          focusInput: () => focusStartPageField(page),
          // A press on nothing leaves focus on the body or a wrapper around the page.
          ownsOutsideFocus: (active) =>
            active?.contains(page) === true && !hasVisibleOverlay({ ignoreDismissed: true })
        })
      : undefined
  }, [root, shown])
  useTypeOnAfterOverlay(root, shown)
  return null
}

/** A dialog can close with nothing to go back to, such as the tab it asked about; then the page's field has it. */
function useTypeOnAfterOverlay(root: React.RefObject<HTMLElement | null>, shown: boolean): void {
  useEffect(() => {
    const page = root.current
    if (!shown || !page) {
      return
    }
    let field: EventTarget | null = null
    const onFocusIn = (event: FocusEvent): void => {
      field = event.target
    }
    page.addEventListener('focusin', onFocusIn)
    const unsubscribe = subscribeOverlayCloses(() => {
      if (
        document.activeElement !== document.body ||
        !selectStartPageShown(useAppStore.getState())
      ) {
        return
      }
      if (field instanceof HTMLElement && field.isConnected) {
        field.focus({ preventScroll: true })
      } else {
        focusStartPageField(page)
      }
    })
    return () => {
      page.removeEventListener('focusin', onFocusIn)
      unsubscribe()
    }
  }, [root, shown])
}

/** Runs last, so a list, menu or dialog that Escape closes has claimed it by then. */
function useLeaveOnEscape(root: React.RefObject<HTMLElement | null>, shown: boolean): void {
  useEffect(() => {
    if (!shown) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event) ||
        !(target instanceof Element) ||
        // Focus rests on the body once a control of the page that held it goes away.
        !(target === document.body || target.closest('[data-start-page]')) ||
        !selectStartPageShown(useAppStore.getState()) ||
        hasVisibleOverlay()
      ) {
        return
      }
      event.preventDefault()
      closeStartPage()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [root, shown])
}

/** A tab the user made from outside the page (New tab, a file) comes to the front, as over any tab. */
function useLeaveForNewFrontTab(
  focused: React.RefObject<EventTarget | null>,
  worktreeId: string | null,
  groupId: string | null
): void {
  const group = useAppStoreEntry('groupsByWorktree', groupId === null ? null : worktreeId)?.find(
    ({ id }) => id === groupId
  )
  const frontTabId = group?.activeTabId ?? null
  const before = useRef<{ group: TabGroup; seen: Set<string> } | null>(null)
  useEffect(() => {
    if (!group) {
      before.current = null
      return
    }
    if (before.current?.group.id !== group.id) {
      before.current = { group, seen: new Set(group.tabOrder) }
    }
    const { group: last, seen } = before.current
    before.current.group = group
    if (!frontTabId || seen.has(frontTabId)) {
      return
    }
    seen.add(frontTabId)
    // A tab that closed brings the one next to it forward, which nobody opened.
    const tookOver =
      last.tabOrder.includes(frontTabId) &&
      last.activeTabId !== null &&
      !group.tabOrder.includes(last.activeTabId)
    // One that appears while the user is at work here was not theirs.
    if (!tookOver && focused.current !== document.activeElement) {
      appStoreActions.leaveStartPage()
    }
  }, [group, frontTabId, focused])
}
