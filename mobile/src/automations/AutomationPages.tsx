import { memo, type ReactNode } from 'react'
import { OptionPager } from '../components/bottom-drawer/BottomDrawer'
import type { useAutomationPageStack } from './use-automation-page-stack'

/** The list, an automation pushed over it and a run pushed over either, as MCP's pages push. */
export function AutomationPages(props: {
  stack: Pick<ReturnType<typeof useAutomationPageStack>, 'pager' | 'runPager'>
  list: ReactNode
  detail: ReactNode
  run: ReactNode
}) {
  const { pager, runPager } = props.stack
  return (
    <OptionPager
      pager={pager}
      fill
      main={<CoveredPage covered={pager.page !== null}>{props.list}</CoveredPage>}
      page={
        pager.page === 'run' ? (
          props.run
        ) : pager.page === 'detail' ? (
          <OptionPager
            pager={runPager}
            fill
            main={<CoveredPage covered={runPager.page !== null}>{props.detail}</CoveredPage>}
            page={runPager.page ? props.run : null}
          />
        ) : null
      }
    />
  )
}

// A page under a pushed one is hidden and takes no touches, so it keeps its last render instead of
// re-rendering on every catalog poll and runs read; it catches up the moment it is uncovered.
const CoveredPage = memo(
  function CoveredPage(props: { covered: boolean; children: ReactNode }) {
    return props.children
  },
  (previous, next) => previous.covered && next.covered
)
