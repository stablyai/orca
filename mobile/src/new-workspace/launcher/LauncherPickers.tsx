import { Folders, MessageSquare } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  getMobileWorkspaceRepoBadgeColor,
  type MobileWorkspaceRepo
} from '../creation/forms/new-worktree-modal-types'
import type { useNewWorkspaceAddProject } from '../creation/modal/use-new-workspace-add-project'
import type { NewWorkspaceGroupOption } from '../creation/modal/use-new-workspace-group-target'
import type { NewWorktreeDrawerView } from '../creation/modal/use-new-worktree-drawer-navigation'
import { useNewWorkspaceProjectSections } from '../creation/modal/use-new-workspace-project-picker'
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'
import type { WorkspaceAgentPicker } from '../creation/runtime/use-new-workspace-agent-selection'
import type { NewWorkspaceProjectOption } from '../source-selection/presentation/new-workspace-project-targets'
import { LauncherListPicker } from './LauncherListPicker'
import { LauncherModelPicker } from './LauncherModelPicker'
import type { LauncherPickerBack } from './launcher-navigation'
import { LauncherPlaceIcon, LauncherProjectDot } from './launcher-place-icons'
import { launcherPlaceBranch, launcherPlaceName } from './launcher-places'
import type { useLauncherBots } from './use-launcher-bots'
import type { LauncherModels } from './use-launcher-models'
import type { useLauncherPlace } from './use-launcher-place'

/** The launcher's searched lists: every project, every workspace of one, and who does the work. */
export function LauncherPickers(props: {
  view: NewWorktreeDrawerView
  projectPickerItems: readonly NewWorkspaceProjectOption<MobileWorkspaceRepo>[]
  recentProjectIds?: readonly string[]
  selectedProjectId: string | null
  groupPick: ReturnType<typeof useNewWorkspaceAddProject>['groupPick']
  /** Set when this computer takes new projects from the phone. */
  onAddProject: (() => void) | undefined
  onPickRepo: (repo: MobileWorkspaceRepo) => void
  onPickGroup: (group: NewWorkspaceGroupOption['group']) => void
  placement: ReturnType<typeof useLauncherPlace>
  selectedRepoIsGit: boolean
  onPickPlace: (worktreeId: string) => void
  agentPicker: WorkspaceAgentPicker
  /** Says what agents wait for, in place of the picker's own notice. */
  agentNotice?: string
  models: LauncherModels
  bots: ReturnType<typeof useLauncherBots>
  onPickAgent: (agent: NewWorktreeAgentOption, model?: string, effort?: string) => void
  onClose: () => void
  agentBack: LauncherPickerBack
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { view, groupPick, placement, selectedRepoIsGit, selectedProjectId, bots, onClose } = props
  const projectList = useNewWorkspaceProjectSections(
    props.projectPickerItems,
    groupPick.options,
    props.recentProjectIds ?? [],
    t
  )
  return (
    <>
      <LauncherListPicker
        visible={view === 'project'}
        placeholder={t('newWorkspace.launcher.searchProjects', 'Search projects')}
        items={[...(groupPick.noProject ? [groupPick.noProject] : []), ...projectList.items]}
        leadingItems={groupPick.noProject ? [groupPick.noProject] : undefined}
        sections={projectList.sections}
        describe={(item) => item}
        renderIcon={(item) =>
          'group' in item ? (
            item === groupPick.noProject ? (
              <MessageSquare size={18} color={colors.textSecondary} />
            ) : (
              <Folders size={18} color={colors.textSecondary} />
            )
          ) : (
            <LauncherProjectDot color={getMobileWorkspaceRepoBadgeColor(item.repo)} />
          )
        }
        selectedId={groupPick.pickedName ? groupPick.selectedOptionId : selectedProjectId}
        onPick={(item) => {
          if ('group' in item) {
            props.onPickGroup(item.group)
          } else if (item.id !== selectedProjectId || groupPick.pickedName != null) {
            props.onPickRepo(item.repo)
          }
        }}
        action={
          props.onAddProject
            ? {
                label: t('components.newWorktreeModalDrawers.addProject', 'Add project…'),
                onPress: props.onAddProject
              }
            : undefined
        }
        onClose={onClose}
      />
      <LauncherListPicker
        visible={view === 'place'}
        placeholder={t('newWorkspace.launcher.searchWorkspaces', 'Search workspaces')}
        items={placement.places}
        describe={(row) => ({
          id: row.worktreeId,
          label: launcherPlaceName(row, selectedRepoIsGit, t),
          detail: launcherPlaceBranch(row)
        })}
        renderIcon={(row) => <LauncherPlaceIcon place={row} isGit={selectedRepoIsGit} />}
        selectedId={placement.place?.worktreeId ?? null}
        onPick={(row) => props.onPickPlace(row.worktreeId)}
        onClose={onClose}
      />
      <LauncherModelPicker
        visible={view === 'agent'}
        agents={props.agentPicker.options}
        selectedAgentId={props.agentPicker.selectedId}
        onConfirmAgent={() => {
          props.agentPicker.confirmSelection()
          props.models.confirmAgent()
        }}
        notice={props.agentNotice ?? props.agentPicker.notice}
        onRetry={props.agentPicker.retry}
        models={props.models}
        bots={bots.bots}
        pickedBotKey={bots.pickedKey}
        onPickAgent={props.onPickAgent}
        onPickBot={bots.pick}
        back={props.agentBack}
        onClose={onClose}
      />
    </>
  )
}
