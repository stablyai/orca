import type { GiteaWorkItemFilter } from '../../../../../src/shared/gitea/gitea-types'
import type { PickerOption } from '../../../components/sheets/PickerModal'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { GiteaView } from '../../mobile-tasks-view-state-types'

// The desktop Gitea page's views and filters; its "All open" is this list's Open.
export function giteaViewOptions(t: Translate): PickerOption<GiteaView>[] {
  return [
    { value: 'all', label: t('tasks.options.all', 'All') },
    { value: 'issues', label: t('tasks.options.issues', 'Issues') },
    { value: 'prs', label: t('tasks.options.pullRequestsKind', 'Pull requests') }
  ]
}

export function giteaFilterOptions(t: Translate): PickerOption<GiteaWorkItemFilter>[] {
  return [
    {
      value: 'all',
      label: t('tasks.options.openState', 'Open'),
      subtitle: t('tasks.options.giteaOpenDescription', 'Open issues and pull requests')
    },
    {
      value: 'assigned',
      label: t('tasks.options.assignedToMe', 'Assigned to me'),
      subtitle: t(
        'tasks.options.giteaAssignedDescription',
        'Open issues and pull requests assigned to you'
      )
    },
    {
      value: 'created',
      label: t('tasks.options.createdState', 'Created'),
      subtitle: t(
        'tasks.options.giteaCreatedDescription',
        'Open issues and pull requests you created'
      )
    },
    {
      value: 'closed',
      label: t('tasks.options.closedState', 'Closed'),
      subtitle: t('tasks.options.giteaClosedDescription', 'Closed issues and pull requests')
    }
  ]
}
