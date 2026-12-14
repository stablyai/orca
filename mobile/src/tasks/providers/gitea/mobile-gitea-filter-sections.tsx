import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { OptionPagerControls } from '../../../components/bottom-drawer/BottomDrawer'
import { ChoiceSection, DrillGroup } from '../../screen/mobile-tasks-filter-sections'
import type { MobileTasksFilterPageKey } from '../../screen/mobile-tasks-filter-pages'
import { giteaFilterOptions, giteaViewOptions } from './mobile-gitea-task-options'

export function GiteaSections({
  model,
  pager
}: {
  model: ConnectionPresentationModel
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const t = useMobileTranslation()
  return (
    <>
      <ChoiceSection
        title={t('tasks.filterSheet.show', 'Show')}
        options={giteaViewOptions(t)}
        selected={model.giteaView}
        onSelect={model.setGiteaView}
      />
      <ChoiceSection
        title={t('tasks.filterSheet.which', 'Which')}
        options={giteaFilterOptions(t)}
        selected={model.giteaFilter}
        onSelect={model.setGiteaFilter}
      />
      <DrillGroup
        pager={pager}
        rows={[
          {
            page: 'repos',
            title: t('tasks.filterSheet.repositories', 'Repositories'),
            value: model.repoPickerLabel
          },
          { page: 'sort', title: t('tasks.filterSheet.sort', 'Sort'), value: model.sortLabel }
        ]}
      />
    </>
  )
}
