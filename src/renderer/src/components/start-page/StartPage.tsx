import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/class-names'
import { subscribeOverlayCloses } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { selectStartPageFocused } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import {
  startPageDraftScope,
  type StartPageDraft,
  type StartPageState
} from '@/store/slices/ui/start-page-state'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import { NewWorkspaceComposerBody } from './NewWorkspaceComposerBody'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  useNativeChatAppearanceStyle
} from '../native-chat/appearance/native-chat-appearance-style'
import { PaneCard } from '../tab-group/panel/PaneCard'
import { RetainedPaneHost } from '../tab-group/retained-pane/RetainedPaneHost'
import {
  closeStartPageTab,
  escapeStartPage,
  returnFocusToFrontPane,
  routeStartPageKey
} from './start-page-focus'
import { focusStartPageField } from '@/lib/workspace/creation/start-page-field-focus'
import { settleStartPage } from './start-page-drafts'
import { withoutRemovedProject } from './start-page-resume'
import { START_PAGE_FRAME_ID, StartPageFrame } from './StartPageFrame'
import { StartPageTab } from './StartPageTab'
import type { StartPageTaskBoxProps } from '@/lib/workspace/creation/start-page-composer-props'
import { StartPageTaskBox } from './StartPageTaskBox'
import { useStartPageTabSlot } from '../tab-group/panel/StartPageTabSlot'
import {
  useGroupIdBehindStartPage,
  useStartPageGroupId
} from '@/lib/workspace/creation/use-start-page-group'

/** One draft: the create form over the whole main area, or as the selected tab of one group. */
export default function StartPage({
  page,
  reserveCollapsedSidebarHeaderSpace
}: {
  page: StartPageState
  reserveCollapsedSidebarHeaderSpace: boolean
}): React.JSX.Element {
  const { id, shown, opened, fullPage } = page
  const appearance = useNativeChatAppearanceStyle(useAppStoreKey('settings'))
  const root = useRef<HTMLDivElement>(null)
  const tabSlot = useStartPageTabSlot()
  const worktreeId = useAppStoreKey('activeWorktreeId')
  const coveredGroupId = useStartPageGroupId()
  const groupId = shown ? coveredGroupId : null
  const groupIdBehind = useGroupIdBehindStartPage(shown)
  useEffect(() => {
    if (shown) {
      focusStartPageField(root.current)
    }
  }, [shown, opened])
  useEffect(() => (shown ? returnFocusToFrontPane : undefined), [shown])
  useTypeOnAfterOverlay(root, shown)
  useLeaveOnEscape(root, shown)
  useLeaveForNewFrontTab(root, worktreeId, groupIdBehind)

  // Once the form is done, what it started goes on without the page.
  const doneAt = useRef(0)
  const close = useCallback(
    (outcome: ComposerSubmitOutcome) => {
      doneAt.current = opened
      settleStartPage(id, outcome)
    },
    [id, opened]
  )
  const reportDraft = useCallback(
    (draft: StartPageDraft) => appStoreActions.reportStartPageDraft(id, draft),
    [id]
  )
  const draftScopeKey = startPageDraftScope(page)
  const taskBox = useMemo(
    () => ({
      draftScopeKey,
      fullPage,
      render: (props: StartPageTaskBoxProps) => (
        <StartPageTaskBox {...props} draftScopeKey={draftScopeKey} />
      )
    }),
    [draftScopeKey, fullPage]
  )
  const isGone = useCallback(
    () =>
      doneAt.current !== opened &&
      !useAppStore.getState().startPages.some((other) => other.id === id),
    [id, opened]
  )
  const focusGroup = useCallback(
    (owner: string) => {
      if (worktreeId && owner !== START_PAGE_FRAME_ID) {
        appStoreActions.focusGroup(worktreeId, owner)
      }
    },
    [worktreeId]
  )
  const [modalData] = useState(() => withoutRemovedProject(page.data, useAppStore.getState().repos))
  return (
    <>
      {shown && groupId === null ? (
        <StartPageFrame
          reserveCollapsedSidebarHeaderSpace={reserveCollapsedSidebarHeaderSpace}
          hasTab={!fullPage}
        />
      ) : null}
      <RetainedPaneHost
        worktreeId={worktreeId ?? ''}
        groupId={groupId ?? START_PAGE_FRAME_ID}
        isVisible={shown}
        isStartPage
        onFocusOwningGroup={focusGroup}
      >
        <div
          ref={root}
          data-start-page=""
          hidden={!shown}
          // A press beside the form keeps the keyboard on the page.
          tabIndex={-1}
          onKeyDown={routeStartPageKey}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-none [&[hidden]]:hidden"
        >
          <NewWorkspaceComposerBody
            modalData={modalData}
            onClose={close}
            isSubmissionCancelled={isGone}
            onDraftChange={reportDraft}
            taskBox={taskBox}
            renderPage={(startsThread, form) => (
              <>
                {shown && tabSlot
                  ? createPortal(
                      <StartPageTab
                        startsThread={startsThread}
                        onActivate={() => focusStartPageField(root.current)}
                        onClose={closeStartPageTab}
                      />,
                      tabSlot
                    )
                  : null}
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
                      'scrollbar-sleek flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-6'
                    )}
                  >
                    {/* The form hangs from here, so a longer task or Options only grows it downward. */}
                    <div className="shrink basis-[30%]" />
                    <div className="w-full max-w-(--chat-content-max-width) shrink-0">{form}</div>
                  </div>
                </PaneCard>
              </>
            )}
          />
        </div>
      </RetainedPaneHost>
    </>
  )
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
        !selectStartPageFocused(useAppStore.getState())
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
        !(target === document.body || target.closest('[data-start-page], [data-start-page-tab]')) ||
        !selectStartPageFocused(useAppStore.getState()) ||
        hasVisibleOverlay()
      ) {
        return
      }
      event.preventDefault()
      escapeStartPage()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [root, shown])
}

/** A tab the user made from outside the page (New tab, a file) comes to the front, as over any tab. */
function useLeaveForNewFrontTab(
  root: React.RefObject<HTMLElement | null>,
  worktreeId: string | null,
  groupId: string | null
): void {
  const group = useAppStoreEntry('groupsByWorktree', worktreeId)?.find(({ id }) => id === groupId)
  const frontTabId = group?.activeTabId ?? null
  const before = useRef<{ groupId: string; tabIds: ReadonlySet<string> } | null>(null)
  useEffect(() => {
    if (!group) {
      before.current = null
      return
    }
    if (before.current?.groupId !== group.id) {
      before.current = { groupId: group.id, tabIds: new Set(group.tabOrder) }
    }
    // One that appears while the user types here was not theirs.
    if (
      frontTabId &&
      !before.current.tabIds.has(frontTabId) &&
      !root.current?.contains(document.activeElement)
    ) {
      appStoreActions.leaveStartPage()
    }
  }, [group, frontTabId, root])
}
