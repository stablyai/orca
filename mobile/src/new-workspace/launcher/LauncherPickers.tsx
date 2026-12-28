import { View } from 'react-native'
import { Folder, FolderPlus, Folders, GitBranch, House } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { newWorktreeFormStylesSheet } from '../creation/forms/new-worktree-form-styles'
import {
  getMobileWorkspaceRepoBadgeColor,
  type MobileWorkspaceRepo
} from '../creation/forms/new-worktree-modal-types'
import type { useNewWorkspaceAddProject } from '../creation/modal/use-new-workspace-add-project'
import type { NewWorkspaceGroupOption } from '../creation/modal/use-new-workspace-group-target'
import type { NewWorktreeDrawerView } from '../creation/modal/use-new-worktree-drawer-navigation'
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'
import type { WorkspaceAgentPicker } from '../creation/runtime/use-new-workspace-agent-selection'
import type { NewWorkspaceProjectOption } from '../source-selection/presentation/new-workspace-project-targets'
import { LauncherListPicker } from './LauncherListPicker'
import { LauncherModelPicker } from './LauncherModelPicker'
import { launcherPlaceBranch, launcherPlaceName, type LauncherPlace } from './launcher-places'
import type { useLauncherBots } from './use-launcher-bots'
import type { LauncherModels } from './use-launcher-models'
import type { useLauncherPlace } from './use-launcher-place'

export function LauncherProjectDot({ color }: { color: string }) {
  const styles = useThemedStyles(newWorktreeFormStylesSheet)
  return <View style={[styles.repoDot, { backgroundColor: color }]} />
}

/** Null is a workspace still to be made. */
export function LauncherPlaceIcon({
  place,
  isGit,
  size = 17
}: {
  place: LauncherPlace | null
  isGit: boolean
  size?: number
}) {
  const colors = useMobileColors()
  const Icon = !place ? FolderPlus : place.isMainWorktree ? House : isGit ? GitBranch : Folder
  return <Icon size={size} color={colors.textSecondary} strokeWidth={2} />
}

/** The launcher's searched lists: every project, every workspace of one, and who does the work. */
export function LauncherPickers(props: {
  view: NewWorktreeDrawerView
  projectPickerItems: readonly NewWorkspaceProjectOption<MobileWorkspaceRepo>[]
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
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { view, groupPick, placement, selectedRepoIsGit, selectedProjectId, bots, onClose } = props
  return (
    <>
      <LauncherListPicker
        visible={view === 'project'}
        placeholder={t('newWorkspace.launcher.searchProjects', 'Search projects')}
        items={[...props.projectPickerItems, ...groupPick.options]}
        renderIcon={(item) =>
          'group' in item ? (
            <Folders size={18} color={colors.textSecondary} />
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
        items={placement.places.map((row) => ({
          id: row.worktreeId,
          label: launcherPlaceName(row, selectedRepoIsGit, t),
          detail: launcherPlaceBranch(row),
          row
        }))}
        renderIcon={({ row }) => <LauncherPlaceIcon place={row} isGit={selectedRepoIsGit} />}
        selectedId={placement.place?.worktreeId ?? null}
        onPick={(item) => props.onPickPlace(item.id)}
        onClose={onClose}
      />
      <LauncherModelPicker
        visible={view === 'agent'}
        agents={props.agentPicker.options}
        selectedAgentId={props.agentPicker.selectedId}
        notice={props.agentNotice ?? props.agentPicker.notice}
        onRetry={props.agentPicker.retry}
        models={props.models}
        bots={bots.bots}
        botHostKey={bots.hostKey}
        pickedBotId={bots.bot?.id ?? null}
        onPickAgent={props.onPickAgent}
        onPickBot={bots.pick}
        onClose={onClose}
      />
    </>
  )
}
