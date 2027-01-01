import { useEffect, useRef, useState } from 'react'
import { useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { useListBeside, type Unasked } from '../layout/list-beside'
import { useBackClaim } from '../navigation/use-back-claim'
import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'
import type { AutomationRunScope } from './use-automation-runs'

// A run page sits over the list (from the Runs tab) or over the automation it belongs to.
type OpenedAutomationRun = { run: MobileAutomationRun; scope: AutomationRunScope }
type StackView = 'list' | 'detail' | 'run-over-list' | 'run-over-detail'

/** Automations' pages pushed like MCP's: list → automation → run, each keeping its own scroll.
 *  With `onLeave`, Back from the automation leaves the screen instead of showing the list. While the list
 *  stands beside them, another of its rows takes the open one's place. */
export function useAutomationPageStack(onDetailOpen: () => void, onLeave?: () => void) {
  const own = useListBeside(!onLeave)
  const pager = useOptionPager<'detail' | 'run'>()
  const runPager = useOptionPager<'run'>()
  // Kept while a page slides away, so it leaves with what it showed.
  const [opened, setOpened] = useState<MobileAutomationRow | null>(null)
  const [openedRun, setOpenedRun] = useState<OpenedAutomationRun | null>(null)
  // Uncovered the moment Back starts, not when the slide ends, so a page shows what Back changed as it slides in.
  const [listCovered, setListCovered] = useState(false)
  const [detailCovered, setDetailCovered] = useState(false)
  // Opened straight on a run, the run is the screen's own page and Back from it leaves.
  const [runRooted, setRunRooted] = useState(false)
  // The automation last open, once the list lost it.
  const [dropped, setDropped] = useState<string | null>(null)
  // Live view and version, updated on navigation start so late replies cannot mutate a left page.
  const view = useRef<StackView>('list')
  const version = useRef(0)

  const unasked = useRef<Unasked>(null)
  function openDetail(selected: MobileAutomationRow, slide = true) {
    unasked.current = null
    const outerIsDetail = view.current === 'detail' || view.current === 'run-over-detail'
    version.current++
    view.current = 'detail'
    setDropped(null)
    setOpened(selected)
    setOpenedRun(null)
    runPager.forget()
    setDetailCovered(false)
    // The one runs read follows the automation now, so the list under it shows the tab that doesn't use it.
    onDetailOpen()
    if (outerIsDetail) {
      return
    }
    setListCovered(true)
    if (slide && !own.beside) {
      pager.open('detail')
    } else {
      pager.show('detail')
    }
  }
  /** The open page goes at once, without a slide. */
  function clear() {
    version.current++
    view.current = 'list'
    setListCovered(false)
    setOpened(null)
    setOpenedRun(null)
    runPager.forget()
    pager.forget()
  }
  function closeDetail() {
    if (view.current === 'list') {
      return
    }
    if (own.beside) {
      clear()
      return
    }
    const closingAt = ++version.current
    view.current = 'list'
    setListCovered(false)
    pager.closeThen(() => {
      if (version.current !== closingAt) {
        return
      }
      setOpened(null)
      setOpenedRun(null)
      runPager.forget()
    })
  }
  const leaveScreen =
    onLeave &&
    (() => {
      setListCovered(false)
      onLeave()
    })
  /** The open automation was deleted: its page goes, or with the run over it once that is left. */
  function dropDetail() {
    setDropped(opened?.automation.id ?? null)
    if (view.current !== 'run-over-detail') {
      closeDetail()
    }
  }
  // The open actions stay stable across renders, so the compiler can reuse run selection handlers.
  const openFromList = pager.open
  const showOverList = pager.show
  const openFromDetail = runPager.open
  function openRun(run: MobileAutomationRun, scope: AutomationRunScope, rooted = false) {
    if (view.current !== 'list' && !(own.beside && view.current === 'run-over-list')) {
      return
    }
    unasked.current = null
    version.current++
    view.current = 'run-over-list'
    setOpenedRun({ run, scope })
    setListCovered(true)
    setRunRooted(rooted)
    if (rooted || own.beside) {
      showOverList('run')
    } else {
      openFromList('run')
    }
  }
  function detailVisit(): number | null {
    return view.current === 'detail' ? version.current : null
  }
  function openDetailRun(
    visit: number | null,
    run: MobileAutomationRun,
    scope: AutomationRunScope
  ): boolean {
    if (visit === null || view.current !== 'detail' || version.current !== visit) {
      return false
    }
    version.current++
    view.current = 'run-over-detail'
    setOpenedRun({ run, scope })
    setDetailCovered(true)
    openFromDetail('run')
    return true
  }
  function closeRun() {
    if (view.current !== 'run-over-list' && view.current !== 'run-over-detail') {
      return
    }
    if (view.current === 'run-over-detail' && dropped) {
      closeDetail()
      return
    }
    const overList = view.current === 'run-over-list'
    const closingAt = ++version.current
    if (overList) {
      view.current = 'list'
      setListCovered(false)
    } else {
      view.current = 'detail'
      setDetailCovered(false)
    }
    ;(overList ? pager : runPager).closeThen(() => {
      if (version.current === closingAt) {
        setOpenedRun(null)
      }
    })
  }
  const runOverList = pager.page === 'run'
  const runVisible = runOverList || (pager.page === 'detail' && runPager.page !== null)
  // Back closes the top page. With none open, or on the page a rooted screen opened on, nothing
  // claims it, so the screen's own Back and swipe leave.
  const rootPage = onLeave !== undefined && !runPager.page && (pager.page === 'detail' || runRooted)
  const overDetail = !runOverList && runPager.page !== null
  /** Back from a page the list opened: none beside it, and the list again where it was folded away. */
  const fromList = (close: () => void) => (own.beside ? null : (own.showList ?? close))
  const leaveRun = overDetail ? closeRun : fromList(closeRun)
  const topBack = overDetail || runOverList ? leaveRun : fromList(closeDetail)
  useBackClaim(
    pager.page && !rootPage && topBack
      ? () => {
          topBack()
          return true
        }
      : null
  )
  return {
    pager,
    runPager,
    opened,
    setOpened,
    openedRun: runVisible ? openedRun : null,
    own,
    unasked,
    listCovered: listCovered && !own.beside,
    pageBeside: listCovered && own.beside,
    pageOpen: listCovered,
    detailCovered,
    detailVisit,
    openDetail,
    clear,
    /** Another tab's list starts with nothing open beside it. */
    clearBeside: own.beside ? clear : () => {},
    leaveDetail: leaveScreen ?? fromList(closeDetail),
    /** The open automation is no more; beside the list its row's absence says so, and another may be open by then. */
    leaveRemoved: leaveScreen ?? (own.beside ? () => {} : closeDetail),
    dropDetail,
    dropped,
    openRun,
    openDetailRun,
    leaveRun: runRooted && onLeave ? onLeave : leaveRun
  }
}

/** The open automation as the list has it now. One deleted here or elsewhere takes its page with it. */
export function useOpenAutomation(
  { opened, pageOpen, dropped, dropDetail, openDetail }: ReturnType<typeof useAutomationPageStack>,
  { rows, loaded }: { rows: MobileAutomationRow[]; loaded: boolean },
  rooted: boolean
): MobileAutomationRow | null {
  const id = opened?.automation.id ?? dropped
  const listed = rows.find((row) => row.automation.id === id)
  useEffect(() => {
    if (opened && pageOpen && loaded && !listed) {
      dropDetail()
    } else if (rooted && !opened && listed) {
      // A project on the move hides its automations for a while, and here no row opens one that is back.
      openDetail(listed, false)
    }
  })
  return opened && (listed ?? opened)
}
