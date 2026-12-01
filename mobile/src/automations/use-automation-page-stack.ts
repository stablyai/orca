import { useState } from 'react'
import { useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { useBackClaim } from '../navigation/use-back-claim'
import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'
import type { AutomationRunScope } from './use-automation-runs'

// A run page sits over the list (from the Runs tab) or over the automation it belongs to.
export type OpenedAutomationRun = { run: MobileAutomationRun; scope: AutomationRunScope }

/** Automations' pages pushed like MCP's: list → automation → run, each keeping its own scroll. */
export function useAutomationPageStack(onDetailOpen: () => void) {
  const pager = useOptionPager<'detail' | 'run'>()
  const runPager = useOptionPager<'run'>()
  // Kept while a page slides away, so it leaves with what it showed.
  const [opened, setOpened] = useState<MobileAutomationRow | null>(null)
  const [openedRun, setOpenedRun] = useState<OpenedAutomationRun | null>(null)
  const runOverList = pager.page === 'run'
  // Uncovered the moment Back starts, not when the slide ends, so a page shows what Back changed as it slides in.
  const [listCovered, setListCovered] = useState(false)
  const [detailCovered, setDetailCovered] = useState(false)
  function openDetail(selected: MobileAutomationRow, slide = true) {
    setOpened(selected)
    // The one runs read follows the automation now, so the list under it shows the tab that doesn't use it.
    onDetailOpen()
    if (pager.page === 'detail') {
      return
    }
    runPager.forget()
    setListCovered(true)
    setDetailCovered(false)
    if (slide) {
      pager.open('detail')
    } else {
      pager.show('detail')
    }
  }
  function closeDetail() {
    setListCovered(false)
    pager.closeThen(() => {
      setOpened(null)
      setOpenedRun(null)
      runPager.forget()
    })
  }
  function openRun(run: MobileAutomationRun, scope: AutomationRunScope) {
    setOpenedRun({ run, scope })
    if (pager.page === 'detail') {
      setDetailCovered(true)
      runPager.open('run')
    } else {
      setListCovered(true)
      pager.open('run')
    }
  }
  function closeRun() {
    if (runOverList) {
      setListCovered(false)
    } else {
      setDetailCovered(false)
    }
    ;(runOverList ? pager : runPager).closeThen(() => setOpenedRun(null))
  }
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
    openedRun,
    listCovered,
    detailCovered,
    openDetail,
    closeDetail,
    openRun,
    closeRun
  }
}
