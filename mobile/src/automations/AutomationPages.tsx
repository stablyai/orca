import { memo, useEffect, type ReactNode } from 'react'
import { Plus } from 'lucide-react-native'
import { OptionPager } from '../components/bottom-drawer/BottomDrawer'
import { OwnList, PickedInList, useFirstBeside, NothingPicked } from '../layout/list-beside'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { NewInSearchBarContext } from './AutomationList'
import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'
import type { useAutomationPageStack } from './use-automation-page-stack'
import type { AutomationRunScope } from './use-automation-runs'

type AutomationPageStack = ReturnType<typeof useAutomationPageStack>

/** What the list shows, for its first row. */
type InView = {
  tab: 'automations' | 'runs'
  catalog: { loaded: boolean; onServer: boolean; rows: readonly MobileAutomationRow[] }
  listSearch: { query: string }
  runFilters: { scope: AutomationRunScope; outcome: string; query: string }
  history: { loading: boolean; runs: readonly MobileAutomationRun[] }
}

/** The list, an automation pushed over it and a run pushed over either, as MCP's pages push. */
export function AutomationPages(props: {
  inView: InView
  stack: AutomationPageStack
  /** Starts a new automation; null while none can be. */
  onNew: (() => void) | null
  list: ReactNode
  detail: ReactNode
  run: ReactNode
}) {
  const t = useMobileTranslation()
  const { own, pager, runPager, listCovered, detailCovered } = props.stack
  const { tab, catalog, history } = props.inView
  const settled = catalog.loaded && (tab === 'automations' || !history.loading)
  const hasRows = (tab === 'automations' ? catalog.rows : history.runs).length > 0
  const { picked, onTouchPage } = useFirstAutomation(props.stack, props.inView)
  const primary = own.beside
    ? {
        icon: Plus,
        accessibilityLabel: t('automations.mobile.newAutomation', 'New automation'),
        disabled: props.onNew === null,
        onPress: () => props.onNew?.()
      }
    : undefined
  const page =
    pager.page === 'run' ? (
      props.run
    ) : pager.page === 'detail' ? (
      <OptionPager
        pager={runPager}
        fill
        main={<CoveredPage covered={detailCovered}>{props.detail}</CoveredPage>}
        page={runPager.page ? props.run : null}
      />
    ) : null
  return (
    <OptionPager
      pager={pager}
      fill
      beside={own.beside}
      main={
        <OwnList
          list={own}
          picked={picked}
          empty={settled ? <NothingPicked hasRows={hasRows} /> : null}
        >
          <NewInSearchBarContext value={primary}>
            <CoveredPage covered={listCovered}>{props.list}</CoveredPage>
          </NewInSearchBarContext>
        </OwnList>
      }
      page={
        page && (
          <PickedInList key={picked} list={own} onTouch={onTouchPage}>
            {page}
          </PickedInList>
        )
      }
    />
  )
}

// A page under a pushed one is hidden and takes no touches, so it keeps its last render instead of
// re-rendering on every catalog poll and runs read; it catches up the moment Back starts.
const CoveredPage = memo(
  function CoveredPage(props: { covered: boolean; children: ReactNode }) {
    return props.children
  },
  (previous, next) => previous.covered && next.covered
)

/** Beside the list with nothing open, its first row's page: of the tab in view, unless a search or filter narrows it. */
function useFirstAutomation(
  { own, unasked, opened, openedRun, openDetail, openRun, clear }: AutomationPageStack,
  { tab, catalog, listSearch, runFilters, history }: InView
) {
  const row = tab === 'automations' && catalog.loaded && !listSearch.query && catalog.rows[0]
  const run =
    tab === 'runs' &&
    !runFilters.query &&
    runFilters.outcome === 'all' &&
    !history.loading &&
    history.runs[0]
  const picked = opened?.automation.id ?? openedRun?.run.id ?? null
  // The one runs read follows the open run, so the list couldn't show another automation's beside it.
  const { scope } = runFilters
  const filtered = own.beside && !opened && openedRun !== null && openedRun.scope !== scope
  useEffect(() => {
    if (filtered) {
      clear()
    }
  })
  const onTouchPage = useFirstBeside(own, {
    unasked,
    picked,
    // Opening one could start a server, which waits to be asked.
    first: catalog.onServer ? null : row ? row.automation.id : run ? run.id : null,
    show: () => {
      if (row) {
        openDetail(row)
      } else if (run) {
        openRun(run, runFilters.scope)
      }
    },
    drop: clear
  })
  return { picked, onTouchPage }
}
