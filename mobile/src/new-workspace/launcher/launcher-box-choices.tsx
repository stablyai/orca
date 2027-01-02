import type {
  SmartModeAvailabilityInput,
  SourcePage
} from '../source-selection/mobile-smart-source-modes'
import type { useLauncherAttachments } from './use-launcher-attachments'
import { CornerDownRight, FolderPlus, MessageSquare, Plus, Search } from 'lucide-react-native'
import type { Dispatch, SetStateAction } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { HostKindIcon } from '../../components/icons/HostKindIcon'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  getMobileWorkspaceRepoBadgeColor,
  type MobileWorkspaceRepo
} from '../creation/forms/new-worktree-modal-types'
import type { useNewWorkspaceAddProject } from '../creation/modal/use-new-workspace-add-project'
import type { useNewWorkspaceAgentSelection } from '../creation/runtime/use-new-workspace-agent-selection'
import type { useNewWorkspaceSetupScript } from '../creation/runtime/use-new-workspace-setup-script'
import type {
  NewWorkspaceProjectOption,
  NewWorkspaceRunTargetOption
} from '../source-selection/presentation/new-workspace-project-targets'
import type { MobileComposerSource } from '../source-selection/use-mobile-composer-source'
import type { LauncherBoxModel, LauncherMenu } from './LauncherBox'
import type { LauncherDictation } from './launcher-dictation'
import type { LauncherView } from './launcher-navigation'
import { LauncherPlaceIcon, LauncherProjectDot } from './launcher-place-icons'
import { launcherPlaceBranchDetail, launcherPlaceName, type LauncherPlace } from './launcher-places'
import type { useLauncherBots } from './use-launcher-bots'
import type { LauncherModels } from './use-launcher-models'
import type { useLauncherPlace } from './use-launcher-place'

/** A menu stays short; its search row opens the whole list. */
const MENU_PROJECTS = 5
const MENU_PLACES = 3

type AddProject = ReturnType<typeof useNewWorkspaceAddProject>
type Placement = ReturnType<typeof useLauncherPlace>

export type LauncherBoxArgs = {
  t: Translate
  prompt: string
  setPrompt: (text: string) => void
  note: string
  setNote: (note: string) => void
  menu: LauncherMenu | null
  setMenu: Dispatch<SetStateAction<LauncherMenu | null>>
  composer: MobileComposerSource
  dictation: LauncherDictation
  agentSelection: ReturnType<typeof useNewWorkspaceAgentSelection>
  models: LauncherModels
  placement: Placement
  bots: ReturnType<typeof useLauncherBots>
  groupPick: AddProject['groupPick']
  addProject: Pick<AddProject, 'available' | 'open'>
  setupScript: ReturnType<typeof useNewWorkspaceSetupScript>
  needsSetupChoice: boolean
  reposChanged: boolean
  projectPickerItems: readonly NewWorkspaceProjectOption<MobileWorkspaceRepo>[]
  selectedProject: NewWorkspaceProjectOption<MobileWorkspaceRepo> | null
  selectedRepo: MobileWorkspaceRepo | null
  selectedRepoIsGit: boolean
  /** A project on this computer, for going back to it. */
  localRepo: MobileWorkspaceRepo | null
  runTarget: { label: string; hostId: ExecutionHostId } | null
  runTargets: readonly NewWorkspaceRunTargetOption<MobileWorkspaceRepo>[]
  pickRunTarget: (repo: MobileWorkspaceRepo) => void
  installationByServer: ReadonlyMap<ExecutionHostId, string> | undefined
  sourceAvailability: SmartModeAvailabilityInput
  openSource: (page: SourcePage) => void
  attachments: ReturnType<typeof useLauncherAttachments>
  sshBlocked: boolean
  projectCapabilities: readonly string[] | undefined
  reachable: { project: boolean; desktop: boolean }
  busy: boolean
  canCreate: boolean
  lockWith: <Args extends unknown[]>(fn: (...args: Args) => void) => (...args: Args) => void
  error: string
  setError: (error: string) => void
  openView: (view: LauncherView) => void
  clearSource: () => void
  pickRepo: (repo: MobileWorkspaceRepo) => void
  submit: () => void
}

export function pickLauncherPlace(
  composer: Pick<
    MobileComposerSource,
    'createSelection' | 'handleClearSmartNameSelection' | 'smartNameSelection'
  >,
  placement: Pick<Placement, 'choose'>,
  worktreeId: string | null
): void {
  if (
    worktreeId !== null &&
    (composer.smartNameSelection !== null || composer.createSelection !== null)
  ) {
    // A source or a named branch starts a new workspace, so another place lets go of it.
    composer.handleClearSmartNameSelection()
  }
  placement.choose(worktreeId)
}

/** What has no repo takes no source, so one picked for a repo goes. */
export function pickLauncherGroup(
  { composer, bots, groupPick }: Pick<LauncherBoxArgs, 'composer' | 'bots' | 'groupPick'>,
  group: Parameters<LauncherBoxArgs['groupPick']['pick']>[0]
): void {
  composer.handleClearSmartNameSelection()
  bots.pick(null)
  groupPick.pick(group)
}

const menuExit = (act: () => void) => ({ closeBeforePress: true, onPress: act })

export function launcherProjectChoice(args: LauncherBoxArgs): LauncherBoxModel['project'] {
  const { t, groupPick, addProject, projectPickerItems, selectedProject, selectedRepo, openView } =
    args
  if (args.bots.recipient) {
    return null
  }
  const shownProjects = projectPickerItems.slice(0, MENU_PROJECTS)
  const { noProject } = groupPick
  const allProjectsShown =
    projectPickerItems.length <= MENU_PROJECTS && groupPick.options.length === 0
  return {
    label:
      groupPick.pickedName ??
      selectedProject?.label ??
      t('components.newWorktreeProjectTargetFields.selectProject', 'Select a project'),
    badgeColor:
      groupPick.pickedName == null && selectedRepo
        ? getMobileWorkspaceRepoBadgeColor(selectedRepo)
        : null,
    menu: () => [
      noProject
        ? [
            {
              id: noProject.id,
              label: noProject.label,
              status: noProject.detail || undefined,
              checked: groupPick.withoutProject,
              icon: MessageSquare,
              onPress: args.lockWith(() => pickLauncherGroup(args, noProject.group))
            }
          ]
        : [],
      shownProjects.map((item) => ({
        id: item.id,
        label: item.label,
        checked: groupPick.pickedName == null && item.id === selectedProject?.id,
        renderIcon: () => (
          <LauncherProjectDot color={getMobileWorkspaceRepoBadgeColor(item.repo)} />
        ),
        onPress: () => {
          // The checked row would otherwise move the project back to its first computer.
          if (item.id !== selectedProject?.id || groupPick.pickedName != null) {
            args.pickRepo(item.repo)
          }
        }
      })),
      allProjectsShown
        ? addProject.available
          ? [
              {
                label: t('components.newWorktreeModalDrawers.addProject', 'Add project…'),
                icon: Plus,
                ...menuExit(() => addProject.open('choose', 'form'))
              }
            ]
          : []
        : [
            {
              label: t('newWorkspace.launcher.allProjects', 'All projects'),
              icon: Search,
              ...menuExit(() => openView('project'))
            }
          ]
    ]
  }
}

export function launcherPlaceChoice(
  args: LauncherBoxArgs,
  startsNew: boolean
): LauncherBoxModel['place'] {
  const { t, composer, placement, groupPick, selectedRepo, selectedRepoIsGit, lockWith, openView } =
    args
  if (
    args.bots.recipient ||
    groupPick.withoutProject ||
    (!selectedRepo && groupPick.pickedName == null)
  ) {
    return null
  }
  const { place, parent } = placement
  const typedName = composer.smartNameSelection === null ? composer.name.trim() : ''
  const newWorkspaceLabel = t('newWorkspace.launcher.newWorkspace', 'New workspace')
  const pickPlace = lockWith((worktreeId: string | null) =>
    pickLauncherPlace(composer, placement, worktreeId)
  )
  const placeAction = (row: LauncherPlace): ActionSheetAction => {
    const label = launcherPlaceName(row, selectedRepoIsGit, t)
    return {
      id: row.worktreeId,
      label,
      status: launcherPlaceBranchDetail(row, label),
      checked: place?.worktreeId === row.worktreeId,
      renderIcon: () => <LauncherPlaceIcon place={row} isGit={selectedRepoIsGit} />,
      onPress: () => pickPlace(row.worktreeId)
    }
  }
  return {
    label: placement.loading
      ? t('common.loading', 'Loading…')
      : placement.missing
        ? t('newWorkspace.launcher.placeGone', 'Choose a workspace')
        : place
          ? launcherPlaceName(place, selectedRepoIsGit, t)
          : parent
            ? t('newWorkspace.launcher.childOf', 'Child of {{name}}', {
                name: launcherPlaceName(parent, selectedRepoIsGit, t)
              })
            : typedName || newWorkspaceLabel,
    icon: <LauncherPlaceIcon place={place} isGit={selectedRepoIsGit} size={15} />,
    menu:
      placement.places.length > 0 || placement.missing
        ? () => {
            const main = placement.places.find((row) => row.isMainWorktree)
            const recent = placement.places.filter((row) => !row.isMainWorktree)
            return [
              recent.length > MENU_PLACES
                ? [
                    {
                      label: t('newWorkspace.launcher.searchWorkspaces', 'Search workspaces'),
                      icon: Search,
                      ...menuExit(() => openView('place'))
                    }
                  ]
                : [],
              [
                {
                  id: 'new',
                  label: newWorkspaceLabel,
                  checked: startsNew && !parent,
                  icon: FolderPlus,
                  onPress: () => pickPlace(null)
                },
                ...(placement.places.length
                  ? [
                      {
                        id: 'child',
                        label: t('newWorkspace.launcher.newChild', 'New child workspace…'),
                        checked: !!parent,
                        icon: CornerDownRight,
                        ...menuExit(() => openView('parent'))
                      }
                    ]
                  : []),
                ...(main ? [placeAction(main)] : [])
              ],
              recent.slice(0, MENU_PLACES).map(placeAction)
            ]
          }
        : null
  }
}

export function launcherRunTarget(args: LauncherBoxArgs): LauncherBoxModel['runTarget'] {
  const { runTarget, runTargets, installationByServer, pickRunTarget, openView } = args
  const group = args.groupPick.selected
  if (args.bots.recipient || args.groupPick.missingName || !runTarget) {
    return null
  }
  const remote = runTarget.hostId !== LOCAL_EXECUTION_HOST_ID
  if (!remote && (group || runTargets.length < 2)) {
    return null
  }
  // A project that isn't on this computer leaves it for one that is.
  const onlyLocal = args.localRepo
  const choices: {
    hostId: ExecutionHostId
    label: string
    repo: MobileWorkspaceRepo | null
  }[] = group ? [{ ...runTarget, repo: null }] : [...runTargets]
  if (onlyLocal && !choices.some(({ hostId }) => hostId === LOCAL_EXECUTION_HOST_ID)) {
    choices.push({ hostId: LOCAL_EXECUTION_HOST_ID, label: '', repo: onlyLocal })
  }
  return {
    label: runTarget.label,
    icon: <HostKindIcon hostId={runTarget.hostId} size={15} />,
    onPress: !group && runTargets.length > 1 ? () => openView('runTarget') : undefined,
    remote,
    choices: choices.map(({ hostId, label, repo }) => ({
      hostId,
      label,
      local: hostId === LOCAL_EXECUTION_HOST_ID,
      checked: hostId === runTarget.hostId,
      installationId: installationByServer?.get(hostId),
      onPick: () => {
        if (repo) {
          pickRunTarget(repo)
        }
      }
    }))
  }
}

export function launcherTags(args: LauncherBoxArgs): LauncherBoxModel['tags'] {
  const { t, composer, note, setNote, openView } = args
  return [
    ...(composer.smartNameSelection
      ? [
          {
            key: 'source',
            kind: composer.smartNameSelection.kind,
            label: composer.smartNameSelection.label,
            onPress: () => openView('details'),
            onRemove: args.clearSource
          }
        ]
      : []),
    // A kept note is shown, so it is never sent unseen.
    ...(note.trim() && !args.groupPick.pickedName
      ? [
          {
            key: 'note',
            kind: 'note' as const,
            label: t('newWorkspace.launcher.noteTag', 'Note: {{note}}', {
              note: note.trim()
            }),
            onPress: () => openView('details'),
            onRemove: () => setNote('')
          }
        ]
      : [])
  ]
}

/** Something under the options icon differs from what a new workspace starts with. */
export function launcherDetailsChanged(args: LauncherBoxArgs): boolean {
  const { composer, note, setupScript } = args
  const group = args.groupPick.selected
  return Boolean(
    args.reposChanged ||
    composer.name.trim() ||
    (group ? false : note.trim()) ||
    composer.branchNameOverride ||
    (setupScript.setupCommand &&
      setupScript.setupRunPolicy !== 'ask' &&
      setupScript.runSetup !== (setupScript.setupRunPolicy === 'run-by-default')) ||
    setupScript.waitForSetupChoice !== null
  )
}
