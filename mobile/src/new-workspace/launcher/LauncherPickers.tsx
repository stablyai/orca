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
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'
import type { WorkspaceAgentPicker } from '../creation/runtime/use-new-workspace-agent-selection'
import type { NewWorkspaceProjectOption } from '../source-selection/presentation/new-workspace-project-targets'
import type { NewWorkspaceProjectSearch } from '../creation/modal/use-new-workspace-project-choices'
import { filterPickerOptions } from '../../components/sheets/picker-option-search'
import { isNewWorkspaceProjectHostRowId } from '../source-selection/presentation/new-workspace-project-search'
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
  selectedProjectId: string | null
  projectSearch: NewWorkspaceProjectSearch
  groupPick: ReturnType<typeof useNewWorkspaceAddProject>['groupPick']
  /** Set when this computer takes new projects from the phone. */
  onAddProject: (() => void) | undefined
  /** `hostChosen`: the row named its host, which then becomes the Run on choice. */
  onPickRepo: (repo: MobileWorkspaceRepo, hostChosen: boolean) => void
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
  const pickedProjectId = groupPick.pickedName ? groupPick.selectedOptionId : selectedProjectId
  return (
    <>
      <LauncherListPicker
        visible={view === 'project'}
        placeholder={t('newWorkspace.launcher.searchProjects', 'Search projects')}
        items={[
          ...(groupPick.noProject ? [groupPick.noProject] : []),
          ...props.projectPickerItems,
          ...groupPick.options
        ]}
        describe={(item) => item}
        filter={(items, query) => [
          ...props.projectSearch.filter(
            items.filter(
              (item): item is NewWorkspaceProjectOption<MobileWorkspaceRepo> => !('group' in item)
            ),
            query
          ),
          ...filterPickerOptions(
            items
              .filter((item) => 'group' in item)
              .map((item) => ({ label: item.label, subtitle: item.detail, item })),
            query
          ).map(({ item }) => item)
        ]}
        isSelected={(id) =>
          id === pickedProjectId ||
          (!groupPick.pickedName && id === props.projectSearch.selectedHostRowId)
        }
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
        selectedId={pickedProjectId}
        onPick={(item) => {
          if ('group' in item) {
            props.onPickGroup(item.group)
          } else if (item.id !== selectedProjectId || groupPick.pickedName != null) {
            props.onPickRepo(item.repo, isNewWorkspaceProjectHostRowId(item.id))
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
