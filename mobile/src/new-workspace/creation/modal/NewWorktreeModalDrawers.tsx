import { View } from 'react-native'
import { getRepoExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { SmartModeAvailabilityInput } from '../../source-selection/mobile-smart-source-modes'
import type { PasteRepoCandidate } from '../../source-selection/smart-source-paste-intent'
import type { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { HostKindIcon } from '../../../components/icons/HostKindIcon'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import type { NewWorktreeAgentOption } from '../runtime/new-worktree-agent-selection'
import type { WorkspaceAgentPicker } from '../runtime/use-new-workspace-agent-selection'
import { newWorktreeFormStylesSheet } from '../forms/new-worktree-form-styles'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import type {
  NewWorkspaceProjectOption,
  NewWorkspaceRunTargetOption
} from '../../source-selection/presentation/new-workspace-project-targets'
import { getMobileWorkspaceRepoBadgeColor } from '../forms/new-worktree-modal-types'
import {
  newWorkspaceProjectHostRowId,
  searchNewWorkspaceProjectOptions,
  searchNewWorkspaceRunTargetOptions
} from '../../source-selection/presentation/new-workspace-project-search'
import { PickerListDrawer } from '../../../components/sheets/PickerListDrawer'
import {
  OrcaHookTrustDrawer,
  type OrcaHookTrustPrompt
} from '../../../components/hook-trust/OrcaHookTrustDrawer'
import { SmartWorkspaceSourceDrawer } from '../../source-selection/presentation/SmartWorkspaceSourceDrawer'
import type { JiraSite, JiraSiteSelection } from '../../../../../src/shared/jira/jira-types'
import type { NewWorktreeDrawerView } from './use-new-worktree-drawer-navigation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { Folders } from 'lucide-react-native'
import type { NewWorkspaceGroupOption } from './use-new-workspace-group-target'

type Composer = ReturnType<typeof useMobileComposerSource>

export function NewWorktreeModalDrawers(props: {
  visible: boolean
  drawerView: NewWorktreeDrawerView
  client: Parameters<typeof SmartWorkspaceSourceDrawer>[0]['client']
  composer: Composer
  sourceAvailability: SmartModeAvailabilityInput
  selectedRepo: MobileWorkspaceRepo | null
  /** The picked repo's host's repos: a source can switch repos only within that host. */
  repos: MobileWorkspaceRepo[]
  pasteRepos: PasteRepoCandidate[]
  jiraSiteId: JiraSiteSelection | null
  jiraSites: readonly JiraSite[]
  sshReady: boolean
  projectPickerItems: NewWorkspaceProjectOption<MobileWorkspaceRepo>[]
  /** Every host's repos, so a search can name the host a project runs on. */
  projectSearchRepos: MobileWorkspaceRepo[]
  hostLabelFor: (repo: MobileWorkspaceRepo) => string
  /** Folder-backed groups, after the projects: picking one makes a folder workspace over the group. */
  groupPickerItems: NewWorkspaceGroupOption[]
  selectedProjectId: string | null
  runTargetPickerItems: NewWorkspaceRunTargetOption<MobileWorkspaceRepo>[]
  agentPicker: WorkspaceAgentPicker
  setupTrustPrompt: OrcaHookTrustPrompt | null
  creating: boolean
  onSourceRepoChange: (repo: MobileWorkspaceRepo) => void
  onRepoChange: (repo: MobileWorkspaceRepo) => void
  onRunTargetChange?: (repo: MobileWorkspaceRepo) => void
  onGroupChange: (group: NewWorkspaceGroupOption['group']) => void
  onAgentChange: (agent: NewWorktreeAgentOption) => void
  onTransitionToForm: () => void
  onApproveSetupTrust: (alwaysTrust: boolean) => void
  onSkipSetupTrust: () => void
  onCloseSetupTrust: () => void
  /** Set when this computer takes new projects from the phone: the project picker's "Add project…". */
  onAddProject: (() => void) | null
}) {
  const styles = useThemedStyles(newWorktreeFormStylesSheet)
  const t = useMobileTranslation()
  const emptyLabel = t('components.newWorktreeModalDrawers.noMatches', 'No matches')
  const colors = useMobileColors()
  return (
    <>
      <SmartWorkspaceSourceDrawer
        visible={props.visible && props.drawerView === 'source'}
        client={props.client}
        composer={props.composer}
        availability={props.sourceAvailability}
        repoId={props.selectedRepo?.id ?? null}
        repos={props.pasteRepos}
        jiraSiteId={props.jiraSiteId}
        jiraSites={props.jiraSites}
        sshReady={props.sshReady}
        onRepoChange={(repoId) => {
          const nextRepo = props.repos.find((repo) => repo.id === repoId)
          if (nextRepo) {
            props.onSourceRepoChange(nextRepo)
          }
        }}
        onClose={props.onTransitionToForm}
      />

      <PickerListDrawer
        visible={props.visible && props.drawerView === 'project'}
        title={t('components.newWorktreeModalDrawers.project', 'Project')}
        items={[...props.projectPickerItems, ...props.groupPickerItems]}
        selectedId={props.selectedProjectId ?? ''}
        isSelected={(item) =>
          item.id === props.selectedProjectId ||
          (props.selectedRepo !== null &&
            item.id ===
              newWorkspaceProjectHostRowId(
                props.selectedProjectId ?? '',
                getRepoExecutionHostId(props.selectedRepo)
              ))
        }
        search={{
          placeholder: t('components.newWorktreeModalDrawers.searchProjects', 'Search projects'),
          emptyLabel,
          filter: (items, query) => {
            const words = query.trim().toLowerCase()
            return [
              ...searchNewWorkspaceProjectOptions(
                items.filter(
                  (item): item is NewWorkspaceProjectOption<MobileWorkspaceRepo> =>
                    !('group' in item)
                ),
                props.projectSearchRepos,
                query,
                props.hostLabelFor
              ),
              ...items.filter((item) => 'group' in item && item.label.toLowerCase().includes(words))
            ]
          }
        }}
        onSelect={(item) => {
          if ('group' in item) {
            props.onGroupChange(item.group)
          } else if (item.id !== props.selectedProjectId) {
            props.onRepoChange(item.repo)
          }
        }}
        onClose={props.onTransitionToForm}
        {...(props.onAddProject
          ? {
              action: {
                label: t('components.newWorktreeModalDrawers.addProject', 'Add project…'),
                onPress: props.onAddProject
              }
            }
          : {})}
        renderIcon={(item) =>
          'group' in item ? (
            <Folders size={18} color={colors.textSecondary} />
          ) : (
            <View
              style={[
                styles.repoDot,
                { backgroundColor: getMobileWorkspaceRepoBadgeColor(item.repo) }
              ]}
            />
          )
        }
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
          emptyLabel,
          filter: searchNewWorkspaceRunTargetOptions
        }}
        renderIcon={(item) => <HostKindIcon hostId={item.hostId} size={18} />}
      />

      <PickerListDrawer
        visible={props.visible && props.drawerView === 'agent'}
        title={t('components.newWorktreeModalDrawers.agent', 'Agent')}
        subtitle={props.agentPicker.notice}
        trailing={
          props.agentPicker.retry
            ? { label: t('common.retry', 'Retry'), onPress: props.agentPicker.retry }
            : undefined
        }
        items={props.agentPicker.options}
        selectedId={props.agentPicker.selectedId}
        onSelect={props.onAgentChange}
        onClose={props.onTransitionToForm}
        renderIcon={(agent) => <MobileAgentIcon agentId={agent.id} size={20} />}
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
