import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { subscribeOverlayCloses } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import {
  selectStartPageShown,
  startPageDraftScope,
  type StartPageDraft,
  type StartPageState
} from '@/store/slices/ui/start-page-state'
import { useAppStoreEntry, useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import { NewWorkspaceComposerBody } from './NewWorkspaceComposerBody'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  useNativeChatAppearanceStyle
} from '../native-chat/appearance/native-chat-appearance-style'
import { PaneCard } from '../tab-group/panel/PaneCard'
import { RetainedPaneHost } from '../tab-group/retained-pane/RetainedPaneHost'
import { closeStartPage, returnFocusToFrontPane, routeStartPageKey } from './start-page-focus'
import { focusStartPageField } from '@/lib/workspace/creation/start-page-field-focus'
import { settleStartPage } from './start-page-drafts'
import { withoutRemovedProject } from './start-page-resume'
import { START_PAGE_FRAME_ID, StartPageFrame } from './StartPageFrame'
import type { StartPageTaskBoxProps } from '@/lib/workspace/creation/start-page-composer-props'
import { StartPageTaskBox } from './StartPageTaskBox'
import { useGroupIdBehindStartPage } from '@/lib/workspace/creation/use-start-page-group'

/** One draft: the create form over the whole main area. */
export default function StartPage({
  page,
  reserveCollapsedSidebarHeaderSpace
}: {
  page: StartPageState
  reserveCollapsedSidebarHeaderSpace: boolean
}): React.JSX.Element {
  const { id, shown, opened } = page
  const threadListOnly = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && showsThreadListOnly(settings)
  )
  const appearance = useNativeChatAppearanceStyle(useAppStoreKey('settings'))
  const root = useRef<HTMLDivElement>(null)
  const worktreeId = useAppStoreKeyWhen(shown, 'activeWorktreeId', (id) => id, null)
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
      threadListOnly,
      render: (props: StartPageTaskBoxProps) => (
        <StartPageTaskBox {...props} draftScopeKey={draftScopeKey} />
      )
    }),
    [draftScopeKey, threadListOnly]
  )
  const isGone = useCallback(
    () =>
      doneAt.current !== opened &&
      !useAppStore.getState().startPages.some((other) => other.id === id),
    [id, opened]
  )
  const [modalData] = useState(() => withoutRemovedProject(page.data, useAppStore.getState().repos))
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
          onKeyDown={routeStartPageKey}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-none [&[hidden]]:hidden"
        >
          <NewWorkspaceComposerBody
            modalData={modalData}
            onClose={close}
            isSubmissionCancelled={isGone}
            onDraftChange={reportDraft}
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
                  <div className="w-full max-w-[calc(var(--chat-content-max-width)*0.92)] shrink-0">
                    {form}
                  </div>
                </div>
              </PaneCard>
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
  root: React.RefObject<HTMLElement | null>,
  worktreeId: string | null,
  groupId: string | null
): void {
  const group = useAppStoreEntry('groupsByWorktree', groupId === null ? null : worktreeId)?.find(
    ({ id }) => id === groupId
  )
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
