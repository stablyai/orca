import { useLayoutEffect, useRef, useState } from 'react'
import { useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { useBackClaim } from '../navigation/use-back-claim'
import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'
import type { AutomationRunScope } from './use-automation-runs'

// A run page sits over the list (from the Runs tab) or over the automation it belongs to.
export type OpenedAutomationRun = { run: MobileAutomationRun; scope: AutomationRunScope }
type StackView = 'list' | 'detail' | 'run-over-list' | 'run-over-detail'

/** Automations' pages pushed like MCP's: list → automation → run, each keeping its own scroll. */
export function useAutomationPageStack(onDetailOpen: () => void) {
  const pager = useOptionPager<'detail' | 'run'>()
  const runPager = useOptionPager<'run'>()
  // Kept while a page slides away, so it leaves with what it showed.
  const [opened, setOpened] = useState<MobileAutomationRow | null>(null)
  const [openedRun, setOpenedRun] = useState<OpenedAutomationRun | null>(null)
  // Uncovered the moment Back starts, not when the slide ends, so a page shows what Back changed as it slides in.
  const [listCovered, setListCovered] = useState(false)
  const [detailCovered, setDetailCovered] = useState(false)
  // Live view and version, updated on navigation start so late replies cannot mutate a left page.
  const view = useRef<StackView>('list')
  const version = useRef(0)
  const pagers = useRef({ pager, runPager })
  useLayoutEffect(() => {
    pagers.current = { pager, runPager }
  }, [pager, runPager])

  function openDetail(selected: MobileAutomationRow, slide = true) {
    const outerIsDetail = view.current === 'detail' || view.current === 'run-over-detail'
    version.current++
    view.current = 'detail'
    setOpened(selected)
    setOpenedRun(null)
    pagers.current.runPager.forget()
    setDetailCovered(false)
    // The one runs read follows the automation now, so the list under it shows the tab that doesn't use it.
    onDetailOpen()
    if (outerIsDetail) {
      return
    }
    setListCovered(true)
    if (slide) {
      pagers.current.pager.open('detail')
    } else {
      pagers.current.pager.show('detail')
    }
  }
  function closeDetail() {
    if (view.current === 'list') {
      return
    }
    const closingAt = ++version.current
    view.current = 'list'
    setListCovered(false)
    pagers.current.pager.closeThen(() => {
      if (version.current !== closingAt) {
        return
      }
      setOpened(null)
      setOpenedRun(null)
      setDetailCovered(false)
      pagers.current.runPager.forget()
    })
  }
  function openRun(run: MobileAutomationRun, scope: AutomationRunScope) {
    version.current++
    setOpenedRun({ run, scope })
    if (view.current === 'detail' || view.current === 'run-over-detail') {
      view.current = 'run-over-detail'
      setDetailCovered(true)
      pagers.current.runPager.open('run')
    } else {
      view.current = 'run-over-list'
      setListCovered(true)
      pagers.current.pager.open('run')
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
    pagers.current.runPager.open('run')
    return true
  }
  function closeRun() {
    if (view.current !== 'run-over-list' && view.current !== 'run-over-detail') {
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
    ;(overList ? pagers.current.pager : pagers.current.runPager).closeThen(() => {
      if (version.current === closingAt) {
        setOpenedRun(null)
      }
    })
  }
  const runOverList = pager.page === 'run'
  const runVisible = runOverList || (pager.page === 'detail' && runPager.page !== null)
  // Back closes the top page; with none open, the screen's own Back leaves.
  useBackClaim(
    pager.page
      ? () => {
          if (runOverList || runPager.page) {
            closeRun()
          } else {
            closeDetail()
          }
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
    listCovered,
    detailCovered,
    detailVisit,
    openDetail,
    closeDetail,
    openRun,
    openDetailRun,
    closeRun
  }
}
