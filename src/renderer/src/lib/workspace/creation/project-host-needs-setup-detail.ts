import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { translate } from '@/i18n/i18n'

export function getNeedsSetupDetail(
  missingGitRemote: boolean,
  pendingSetup: ProjectHostSetup | undefined
): string {
  if (missingGitRemote) {
    return translate(
      'auto.lib.projectHostSetupOptions.hostLocalGitProject',
      'No matched Git remote for this project'
    )
  }
  return pendingSetup
    ? getPendingSetupDetail(pendingSetup)
    : translate('auto.lib.projectHostSetupOptions.locationNotSet', 'Project location not set')
}

function getPendingSetupDetail(setup: ProjectHostSetup): string {
  switch (setup.setupState) {
    case 'not-set-up':
      return translate(
        'auto.lib.projectHostSetupOptions.pendingNotSetUp',
        'Project tracked on this host but not set up'
      )
    case 'setting-up':
      return translate(
        'auto.lib.projectHostSetupOptions.pendingSettingUp',
        'Project setup is in progress'
      )
    case 'error':
      return translate(
        'auto.lib.projectHostSetupOptions.pendingError',
        'Project setup needs attention'
      )
    case 'unsupported':
      return translate(
        'auto.lib.projectHostSetupOptions.pendingUnsupported',
        'Project is unsupported on this host'
      )
    case 'ready':
      return setup.path
  }
}
