import type { SourcePage } from '../../source-selection/mobile-smart-source-modes'
import { useEffect, useRef, useState } from 'react'

export type NewWorktreeDrawerView =
  | 'form'
  | 'transition'
  | 'source'
  | 'project'
  | 'place'
  | 'parent'
  | 'details'
  | 'runTarget'
  | 'agent'
  | 'trust'
  // Add project's views: the form's own drawer shows them in place of the form.
  | 'addChoose'
  | 'addFolder'
  | 'addClone'
  | 'addCreate'
  | 'addCloneInto'
  | 'addCreateIn'

const ADD_PROJECT_VIEWS: ReadonlySet<NewWorktreeDrawerView> = new Set([
  'addChoose',
  'addFolder',
  'addClone',
  'addCreate',
  'addCloneInto',
  'addCreateIn'
])

/** An Add project view, which is the form drawer's content rather than a sheet of its own. */
export function isAddProjectView(view: NewWorktreeDrawerView): boolean {
  return ADD_PROJECT_VIEWS.has(view)
}

// One frame: every sheet shares BottomDrawerModalHost's one native Modal, so there is no second iOS presentation to wait out.
const NEW_WORKTREE_DRAWER_TRANSITION_MS = 16

export function useNewWorktreeDrawerNavigation(modalVisible: boolean): {
  drawerView: NewWorktreeDrawerView
  /** The view the form's drawer shows: during a transition, the one it is leaving, so nothing flashes. */
  formContentView: NewWorktreeDrawerView
  formSheetVisible: boolean
  formSheetInteractive: boolean
  transitionDrawer: (nextView: Exclude<NewWorktreeDrawerView, 'transition'>) => void
  sourcePage: SourcePage | undefined
  openSourceDrawer: (from: 'form' | 'details', page?: SourcePage) => void
  closeSourceDrawer: () => void
  detailsVisible: boolean
  mountPickers: boolean
  mountDrawers: boolean
} {
  // Mount on first use, then keep each set through its native close animation.
  const [mountPickers, setMountPickers] = useState(false)
  const [mountDrawers, setMountDrawers] = useState(false)
  const [drawerView, setDrawerView] = useState<NewWorktreeDrawerView>('form')
  // The view a transition leaves, which the form's drawer keeps showing for that one frame.
  const [leaving, setLeaving] = useState<NewWorktreeDrawerView>('form')
  const drawerTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Cancel queued transitions on close so the next open cannot inherit a stale drawer.
  useEffect(() => {
    if (modalVisible) {
      return
    }
    if (drawerTransitionTimerRef.current) {
      clearTimeout(drawerTransitionTimerRef.current)
      drawerTransitionTimerRef.current = null
    }
    setDrawerView('form')
  }, [modalVisible])

  useEffect(() => {
    return () => {
      if (drawerTransitionTimerRef.current) {
        clearTimeout(drawerTransitionTimerRef.current)
      }
    }
  }, [])

  function transitionDrawer(nextView: Exclude<NewWorktreeDrawerView, 'transition'>): void {
    if (drawerTransitionTimerRef.current) {
      clearTimeout(drawerTransitionTimerRef.current)
    }
    if (drawerView !== 'transition') {
      setLeaving(drawerView)
    }
    setDrawerView('transition')
    drawerTransitionTimerRef.current = setTimeout(() => {
      drawerTransitionTimerRef.current = null
      if (nextView === 'runTarget' || nextView === 'trust' || nextView === 'source') {
        setMountDrawers(true)
      } else if (nextView !== 'form' && !isAddProjectView(nextView)) {
        setMountPickers(true)
      }
      setDrawerView(nextView)
    }, NEW_WORKTREE_DRAWER_TRANSITION_MS)
  }

  // The settings sheet's own pickers go back to it; everything else goes back to the box.
  const [returnTo, setReturnTo] = useState<'form' | 'details'>('form')

  const [sourcePage, setSourcePage] = useState<SourcePage>()
  function openSourceDrawer(from: 'form' | 'details', page?: SourcePage): void {
    setSourcePage(page)
    setReturnTo(from)
    // Keep the form mounted under the picker to preserve the outer content height.
    if (drawerTransitionTimerRef.current) {
      clearTimeout(drawerTransitionTimerRef.current)
    }
    drawerTransitionTimerRef.current = null
    setMountDrawers(true)
    setDrawerView('source')
  }

  const formContentView = drawerView === 'transition' ? leaving : drawerView
  return {
    drawerView,
    mountPickers,
    mountDrawers,
    formContentView,
    // Pickers stack over the pinned form, so closing one reveals it in place and the host is never empty (#16165).
    formSheetVisible: modalVisible,
    formSheetInteractive: formContentView === 'form' || isAddProjectView(formContentView),
    transitionDrawer,
    openSourceDrawer,
    sourcePage,
    closeSourceDrawer: () => transitionDrawer(returnTo),
    // Stays under its source search, so coming back is one motion.
    detailsVisible:
      modalVisible &&
      (formContentView === 'details' || (formContentView === 'source' && returnTo === 'details'))
  }
}
