import { useEffect, useRef } from 'react'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from '../project-board/use-project-board'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  BottomDrawer,
  OptionPager,
  useOptionPager,
  type OptionPagerControls
} from '../../components/bottom-drawer/BottomDrawer'
import { useBottomDrawerModalHostBackClaim } from '../../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { useBackClaim } from '../../navigation/use-back-claim'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { mobileTasksFilterCount, resetMobileTasksFilters } from './mobile-tasks-filter-selection'
import {
  FilterRows,
  MobileTasksFilterPage,
  type MobileTasksFilterPageKey
} from './mobile-tasks-filter-pages'
import { GitHubProjectSections, LinearSections, TabSections } from './mobile-tasks-filter-sections'

function FilterSheetContent({
  model,
  pager,
  onBack,
  onClose
}: {
  model: ConnectionPresentationModel & ProjectBoard
  onBack: () => void
  onClose: () => void
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const t = useMobileTranslation()
  const { provider, tasksView } = model
  const done = {
    label: t('tasks.filterSheet.done', 'Done'),
    symbol: 'check',
    onPress: onClose
  } as const
  const page = pager.page ? (
    <MobileTasksFilterPage model={model} page={pager.page} onBack={onBack} done={done} />
  ) : null
  const main = (
    <>
      <SheetHeader
        title={t('tasks.filterSheet.title', 'Filter & display')}
        leading={{
          label: t('tasks.filterSheet.reset', 'Reset'),
          symbol: 'reset',
          onPress: () => resetMobileTasksFilters(model),
          disabled: !model.taskUiReady || mobileTasksFilterCount(model) === 0
        }}
        trailing={done}
      />
      <FilterRows model={model}>
        {tasksView !== 'board' ? (
          <TabSections model={model} pager={pager} />
        ) : provider === 'github' ? (
          <GitHubProjectSections model={model} pager={pager} />
        ) : (
          <LinearSections model={model} pager={pager} />
        )}
      </FilterRows>
    </>
  )
  return <OptionPager pager={pager} main={main} page={page} />
}

/** A tab's sources, state, scope and sort, or an open board's own options, in one sheet; pickers push inside it instead of replacing it. */
export function MobileTasksFilterSheet({
  model
}: {
  model: ConnectionPresentationModel & ProjectBoard
}) {
  const pager = useOptionPager<MobileTasksFilterPageKey>()
  const leaveProject = () => {
    if (pager.page === 'project') {
      model.cancelGitHubProjectAdd()
    }
  }
  const onBack = () => {
    leaveProject()
    pager.close()
    return true
  }
  const onClose = () => {
    leaveProject()
    model.setShowFilterSheet(false)
  }
  const sources = model.connectedSources.length
  const sourcesRef = useRef(sources)
  // A source that just connected shows ticked among the others.
  useEffect(() => {
    if (sources > sourcesRef.current && pager.page === 'connect') {
      pager.close()
    }
    sourcesRef.current = sources
  }, [pager, sources])
  // Linear's and Jira's forms open over this sheet.
  const covered = model.showLinearConnect || model.showJiraConnect
  const back = pager.page && !covered ? onBack : null
  // Back from a page returns to the main sheet; the drawer's own claim closes it from there.
  useBottomDrawerModalHostBackClaim(back)
  useBackClaim(back)
  return (
    <BottomDrawer
      visible={model.showFilterSheet}
      interactive={!covered}
      onDismissChange={pager.page === 'project' ? model.cancelGitHubProjectAdd : undefined}
      onClose={() => model.setShowFilterSheet(false)}
      onAfterClose={pager.forget}
      scrollResetKey={pager.page}
    >
      <FilterSheetContent model={model} pager={pager} onBack={onBack} onClose={onClose} />
    </BottomDrawer>
  )
}
