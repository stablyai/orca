import { View } from '../../ui/primitives'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  BottomDrawer,
  OptionPager,
  useOptionPager,
  type OptionPagerControls
} from '../../components/bottom-drawer/BottomDrawer'
import { useBottomDrawerModalHostBackClaim } from '../../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { useBackClaim } from '../../navigation/use-back-claim'
import { SegmentedControl } from '../../ui/components/SegmentedControl'
import { SheetHeader } from '../../ui/components/sheet-header'
import { githubKindOptions } from '../task-list/mobile-tasks-options'
import {
  mobileTasksFilterCount,
  resetMobileTasksFilters,
  selectMobileTasksGitHubKind,
  selectMobileTasksProvider
} from './mobile-tasks-filter-selection'
import { MobileTasksFilterPage, type MobileTasksFilterPageKey } from './mobile-tasks-filter-pages'
import {
  ChoiceSection,
  GitHubItemsSections,
  GitHubProjectSections,
  GitLabSections,
  JiraSections,
  LinearSections
} from './mobile-tasks-filter-sections'

function FilterSheetContent({
  model,
  pager
}: {
  model: ConnectionPresentationModel
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const tr = useMobileTranslation()
  const { provider, providerOptions, githubMode, setShowFilterSheet } = model
  const done = {
    label: tr('tasks.filterSheet.done', 'Done'),
    onPress: () => setShowFilterSheet(false)
  }
  const connected =
    !(provider === 'linear' && !model.linearConnected) &&
    !(provider === 'jira' && !model.jiraConnection.connected)
  const page = pager.page ? (
    <MobileTasksFilterPage model={model} page={pager.page} onBack={pager.close} done={done} />
  ) : null
  const main = (
    <>
      <SheetHeader
        kind="form"
        title={tr('tasks.filterSheet.title', 'Filter')}
        cancel={{
          label: tr('tasks.filterSheet.reset', 'Reset'),
          onPress: () => resetMobileTasksFilters(model),
          disabled: mobileTasksFilterCount(model) === 0
        }}
        confirm={done}
      />
      {providerOptions.length > 1 ? (
        <SegmentedControl
          segments={providerOptions.map((option) => ({
            ...option,
            testID: `mobile-tasks-provider-${option.value}`
          }))}
          selected={provider}
          onSelect={(next) => {
            if (next !== provider) {
              selectMobileTasksProvider(model, next)
            }
          }}
          className="mx-4 mt-2"
        />
      ) : null}
      {provider === 'github' ? (
        <ChoiceSection
          title={tr('tasks.filterSheet.show', 'Show')}
          options={githubKindOptions(tr)}
          selected={githubMode === 'project' ? 'project' : model.githubKind}
          onSelect={(kind) => selectMobileTasksGitHubKind(model, kind)}
        />
      ) : null}
      {!connected ? null : provider === 'github' && githubMode === 'project' ? (
        <GitHubProjectSections model={model} pager={pager} />
      ) : provider === 'github' ? (
        <GitHubItemsSections model={model} pager={pager} />
      ) : provider === 'gitlab' ? (
        <GitLabSections model={model} pager={pager} />
      ) : provider === 'linear' ? (
        <LinearSections model={model} pager={pager} />
      ) : (
        <JiraSections model={model} pager={pager} />
      )}
    </>
  )
  return <OptionPager pager={pager} main={main} page={page} />
}

/** Source, what to show, scope and sort in one sheet; pickers push inside it instead of replacing it. */
export function MobileTasksFilterSheet({ model }: { model: ConnectionPresentationModel }) {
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
      {/* BottomDrawer still pads its content 16; Paper content carries its own 16, so it steps back out. */}
      <View className="-mx-4">
        <FilterSheetContent model={model} pager={pager} />
      </View>
    </BottomDrawer>
  )
}
