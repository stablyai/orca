import type { Translate } from '@/i18n/use-translate'
import type { MultiRepoUpgradeBlocker } from '#shared/project/groups/project-group-types'

export function multiRepoUpgradeBlockerCopy(
  t: Translate,
  blocker: MultiRepoUpgradeBlocker | undefined,
  parentPath: string | null | undefined
): string {
  switch (blocker) {
    case 'no-local-repos':
      return t(
        'settings.projectGroup.upgradeUnavailable',
        'This group has no local repositories to upgrade.'
      )
    case 'other-host-project':
      return t(
        'settings.projectGroup.upgradeOtherHostProject',
        "This group can't be upgraded because it includes a project on another host."
      )
    case 'parent-is-git-project':
      return t('wslDriveUnc.blocker.duplicate', '{{drivePath}} is already a project in Orca.', {
        drivePath: parentPath
      })
    case undefined:
      return t('gitGraph.actionRefused', 'The action did not complete.')
  }
}
