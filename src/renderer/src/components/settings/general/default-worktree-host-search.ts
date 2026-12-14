import {
  isOwnedSshTargetId,
  normalizeHostPart
} from '../../../../../shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import {
  isEphemeralVmRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'

export function hasDefaultWorktreeHostChoice(input: {
  runtimeEnvironments: readonly Pick<PublicKnownRuntimeEnvironment, 'source'>[]
  sshTargetLabels: ReadonlyMap<string, string>
  defaultWorktreeHostId?: GlobalSettings['defaultWorktreeHostId']
}): boolean {
  // Paired web sessions only target their single connected host; desktop local/SSH hosts are not routable there.
  if (isWebClientLocation()) {
    return false
  }
  if (normalizeDefaultWorktreeHostId(input.defaultWorktreeHostId) !== null) {
    return true
  }
  for (const targetId of input.sshTargetLabels.keys()) {
    const normalized = normalizeHostPart(targetId)
    if (normalized && !isOwnedSshTargetId(normalized)) {
      return true
    }
  }
  return input.runtimeEnvironments.some(
    (environment) => !isEphemeralVmRuntimeEnvironment(environment)
  )
}

export const getDefaultWorktreeHostSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    targetSectionId: GENERAL_SETTING_ANCHORS.defaultWorktreeHost,
    title: translate(
      'settings.general.defaultWorktreeHost.title',
      'Default host for new worktrees'
    ),
    description: translate(
      'settings.general.defaultWorktreeHost.description',
      'Pre-selected in Run on when creating a worktree, if the project is set up there.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.general.defaultWorktreeHost.keywordHost', 'default host'),
      ...translateSearchKeyword(
        'settings.general.defaultWorktreeHost.keywordRemote',
        'remote host'
      ),
      ...translateSearchKeyword('settings.general.defaultWorktreeHost.keywordRunOn', 'run on'),
      ...translateSearchKeyword('auto.components.settings.general.search.df10666259', 'worktree'),
      ...translateSearchKeyword('auto.components.settings.general.search.7baf524b04', 'workspace'),
      ...translateSearchKeyword('settings.general.defaultWorktreeHost.keywordSsh', 'ssh'),
      ...translateSearchKeyword('settings.general.defaultWorktreeHost.keywordServer', 'server')
    ]
  })
)
