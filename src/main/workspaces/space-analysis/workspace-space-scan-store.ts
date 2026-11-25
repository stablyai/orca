import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

/** The store surface a space scan reads; desktop's Store and orcad's RuntimeStore both satisfy it. */
export type WorkspaceSpaceScanStore = {
  getRepos: Store['getRepos']
  getAllWorktreeMeta?: Store['getAllWorktreeMeta']
  getWorktreeMeta?: Store['getWorktreeMeta']
  getWorktreeMetaForHost?: Store['getWorktreeMetaForHost']
  getProjects?: Store['getProjects']
  getProfileStorageDirectory?: Store['getProfileStorageDirectory']
  getSettings?: () => Partial<
    Pick<
      GlobalSettings,
      'localWindowsRuntimeDefault' | 'experimentalWslHosts' | 'agentCmdOverrides'
    >
  >
}
