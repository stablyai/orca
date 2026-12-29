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
import { MobileTasksFilterPage, type MobileTasksFilterPageKey } from './mobile-tasks-filter-pages'
import { GitHubProjectSections, LinearSections, TabSections } from './mobile-tasks-filter-sections'

function FilterSheetContent({
  model,
  pager
}: {
  model: ConnectionPresentationModel & ProjectBoard
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const tr = useMobileTranslation()
  const { provider, setShowFilterSheet, tasksView } = model
  const done = {
    label: tr('tasks.filterSheet.done', 'Done'),
    onPress: () => setShowFilterSheet(false)
  }
  const page = pager.page ? (
    <MobileTasksFilterPage model={model} page={pager.page} onBack={pager.close} done={done} />
  ) : null
  const main = (
    <>
      <SheetHeader
        title={tr('tasks.filterSheet.title', 'Filter')}
        leading={{
          label: tr('tasks.filterSheet.reset', 'Reset'),
          onPress: () => resetMobileTasksFilters(model),
          disabled: mobileTasksFilterCount(model) === 0
        }}
        trailing={done}
      />
      {tasksView !== 'board' ? (
        <TabSections model={model} pager={pager} />
      ) : provider === 'github' ? (
        <GitHubProjectSections model={model} pager={pager} />
      ) : (
        <LinearSections model={model} pager={pager} />
      )}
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
  const back = pager.page
    ? () => {
        pager.close()
        return true
      }
    : null
  // Back from a page returns to the main sheet; the drawer's own claim closes it from there.
  useBottomDrawerModalHostBackClaim(back)
  useBackClaim(back)
  return (
    <BottomDrawer
      visible={model.taskUiReady && model.showFilterSheet}
      onClose={() => model.setShowFilterSheet(false)}
      onAfterClose={pager.forget}
      scrollResetKey={pager.page}
    >
      <FilterSheetContent model={model} pager={pager} />
    </BottomDrawer>
  )
}
