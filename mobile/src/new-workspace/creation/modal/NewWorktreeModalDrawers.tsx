import { getRepoExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type {
  SmartModeAvailabilityInput,
  SourcePage
} from '../../source-selection/mobile-smart-source-modes'
import type { PasteRepoCandidate } from '../../source-selection/smart-source-paste-intent'
import type { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { HostKindIcon } from '../../../components/icons/HostKindIcon'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import type { NewWorkspaceRunTargetOption } from '../../source-selection/presentation/new-workspace-project-targets'
import { searchNewWorkspaceRunTargetOptions } from '../../source-selection/presentation/new-workspace-project-search'
import { PickerListDrawer } from '../../../components/sheets/PickerListDrawer'
import {
  OrcaHookTrustDrawer,
  type OrcaHookTrustPrompt
} from '../../../components/hook-trust/OrcaHookTrustDrawer'
import { SmartWorkspaceSourceDrawer } from '../../source-selection/presentation/SmartWorkspaceSourceDrawer'
import type { JiraSite, JiraSiteSelection } from '../../../../../src/shared/jira/jira-types'
import type { NewWorktreeDrawerView } from './use-new-worktree-drawer-navigation'

type Composer = ReturnType<typeof useMobileComposerSource>

export function NewWorktreeModalDrawers(props: {
  visible: boolean
  drawerView: NewWorktreeDrawerView
  client: Parameters<typeof SmartWorkspaceSourceDrawer>[0]['client']
  composer: Composer
  sourceAvailability: SmartModeAvailabilityInput
  sourcePage: SourcePage | undefined
  selectedRepo: MobileWorkspaceRepo | null
  /** The picked repo's host's repos: a source can switch repos only within that host. */
  repos: MobileWorkspaceRepo[]
  pasteRepos: PasteRepoCandidate[]
  linearWorkspaceId: string | null
  jiraSiteId: JiraSiteSelection | null
  jiraSites: readonly JiraSite[]
  sshReady: boolean
  runTargetPickerItems: NewWorkspaceRunTargetOption<MobileWorkspaceRepo>[]
  setupTrustPrompt: OrcaHookTrustPrompt | null
  creating: boolean
  onSourceRepoChange: (repo: MobileWorkspaceRepo) => void
  onRepoChange: (repo: MobileWorkspaceRepo) => void
  onRunTargetChange?: (repo: MobileWorkspaceRepo) => void
  onTransitionToForm: () => void
  /** Back to where the source search was opened: the box, or the settings sheet. */
  onCloseSource: (picked?: 'name' | 'source') => void
  onApproveSetupTrust: (alwaysTrust: boolean) => void
  onSkipSetupTrust: () => void
  onCloseSetupTrust: () => void
}) {
  const t = useMobileTranslation()
  return (
    <>
      <SmartWorkspaceSourceDrawer
        visible={props.visible && props.drawerView === 'source'}
        client={props.client}
        composer={props.composer}
        availability={props.sourceAvailability}
        page={props.sourcePage}
        repoId={props.selectedRepo?.id ?? null}
        repos={props.pasteRepos}
        linearWorkspaceId={props.linearWorkspaceId}
        jiraSiteId={props.jiraSiteId}
        jiraSites={props.jiraSites}
        sshReady={props.sshReady}
        onRepoChange={(repoId) => {
          const nextRepo = props.repos.find((repo) => repo.id === repoId)
          if (nextRepo) {
            props.onSourceRepoChange(nextRepo)
          }
        }}
        onClose={props.onCloseSource}
      />

      <PickerListDrawer
        visible={props.visible && props.drawerView === 'runTarget'}
        title={t('components.newWorktreeModalDrawers.runOn', 'Run on')}
        items={props.runTargetPickerItems}
        selectedId={props.selectedRepo ? getRepoExecutionHostId(props.selectedRepo) : ''}
        onSelect={(item) => (props.onRunTargetChange ?? props.onRepoChange)(item.repo)}
        onClose={props.onTransitionToForm}
        search={{
          placeholder: t('components.newWorktreeModalDrawers.searchHosts', 'Search hosts'),
          emptyLabel: t('components.newWorktreeModalDrawers.noMatches', 'No matches'),
          filter: searchNewWorkspaceRunTargetOptions
        }}
        renderIcon={(item) => <HostKindIcon hostId={item.hostId} size={18} />}
      />

      <OrcaHookTrustDrawer
        visible={props.visible && props.drawerView === 'trust' && props.setupTrustPrompt != null}
        prompt={props.setupTrustPrompt}
        busy={props.creating}
        onRunOnce={() => props.onApproveSetupTrust(false)}
        onAlwaysTrust={() => props.onApproveSetupTrust(true)}
        onDontRun={props.onSkipSetupTrust}
        onClose={props.onCloseSetupTrust}
      />
    </>
  )
}
