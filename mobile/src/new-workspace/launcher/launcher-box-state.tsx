import type { Dispatch, SetStateAction } from 'react'
import { Keyboard } from 'react-native'
import { FolderPlus, Plus, Search } from 'lucide-react-native'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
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
import type { NewWorkspaceProjectOption } from '../source-selection/presentation/new-workspace-project-targets'
import type { MobileComposerSource } from '../source-selection/use-mobile-composer-source'
import { LauncherAgentIcon, type LauncherBoxModel, type LauncherMenu } from './LauncherBox'
import { LauncherPlaceIcon, LauncherProjectDot } from './launcher-place-icons'
import { launcherPlaceBranch, launcherPlaceName, type LauncherPlace } from './launcher-places'
import { botsNamed, launcherBotQuery, withoutBotQuery } from './launcher-bot-query'
import type { LauncherDictation } from './launcher-dictation'
import type { LauncherView } from './launcher-navigation'
import type { useLauncherBots } from './use-launcher-bots'
import type { LauncherModels } from './use-launcher-models'
import type { useLauncherPlace } from './use-launcher-place'

/** A menu stays short; its last row opens the whole list with search. */
const MENU_PROJECTS = 5
const MENU_PLACES = 4

type AddProject = ReturnType<typeof useNewWorkspaceAddProject>
type Placement = ReturnType<typeof useLauncherPlace>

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

/** What the box shows and does for everything picked so far. */
export function launcherBoxState(args: {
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
  runTarget: { label: string; hostId: string } | null
  runTargetCount: number
  /** False for a folder or a group, which has no branches or PRs. */
  takesSource: boolean
  sshBlocked: boolean
  reachable: { project: boolean; desktop: boolean }
  busy: boolean
  canCreate: boolean
  lockWith: <Args extends unknown[]>(fn: (...args: Args) => void) => (...args: Args) => void
  error: string
  setError: (error: string) => void
  openView: (view: LauncherView) => void
  openSource: () => void
  clearSource: () => void
  pickRepo: (repo: MobileWorkspaceRepo) => void
  submit: () => void
}): {
  box: LauncherBoxModel
  submit: LauncherBoxModel['submit']
  /** A new workspace, rather than a thread or a bot's chat. */
  startsNew: boolean
  /** Why no agent can be picked yet. */
  agentNotice: string | undefined
  /** A pick that went away speaks over how the last start went. */
  shownError: string
  sendingTask: boolean
} {
  const {
    t,
    prompt,
    setPrompt,
    note,
    setNote,
    menu,
    setMenu,
    composer,
    agentSelection,
    models,
    placement,
    bots,
    groupPick,
    addProject,
    setupScript,
    needsSetupChoice,
    projectPickerItems,
    selectedProject,
    selectedRepo,
    selectedRepoIsGit,
    runTarget,
    busy,
    canCreate,
    lockWith,
    setError,
    openView
  } = args
  const group = groupPick.selected
  const agentNotice =
    args.sshBlocked && agentSelection.formNotice
      ? t('components.newWorktreeFormSheet.connectTargetFirst', 'Connect target first')
      : agentSelection.formNotice
  // While agents are still unknown nobody has chosen a terminal, so the task stays typeable.
  const terminal =
    agentSelection.canCreateWithAgent && agentSelection.selectedAgent.id === '__blank__'
  const { place } = placement
  const { bot } = bots
  const takesText = Boolean(bot) || !terminal
  const botQuery = takesText ? launcherBotQuery(prompt) : null
  const mentioned = botQuery === null ? [] : botsNamed(bots.bots, botQuery)
  const newWorkspaceLabel = t('newWorkspace.launcher.newWorkspace', 'New workspace')
  const startsNew = !bot && !bots.missing && !place && !placement.missing
  const typed = prompt.trim() !== ''
  const canSubmit = bot
    ? !busy && args.reachable.desktop && !bots.away
    : placement.missing || bots.missing
      ? false
      : place
        ? !busy && args.reachable.project && agentSelection.canCreateWithAgent && !args.sshBlocked
        : canCreate && !busy
  const submit = {
    label: t('newWorkspace.launcher.start', 'Start'),
    // Words still on their way belong to this message.
    enabled:
      canSubmit && !args.dictation.busy && (Boolean(bot) || models.confirmingLabel === undefined),
    busy,
    onPress: lockWith(() => {
      setError('')
      Keyboard.dismiss()
      args.submit()
    })
  }
  const setupAsks = startsNew && !group && needsSetupChoice && setupScript.setupCommand !== null
  const typedName = composer.smartNameSelection === null ? composer.name.trim() : ''
  const detailsChanged = Boolean(
    args.reposChanged ||
    composer.name.trim() ||
    (group ? false : note.trim()) ||
    composer.branchNameOverride ||
    (setupScript.setupCommand &&
      setupScript.setupRunPolicy !== 'ask' &&
      setupScript.runSetup !== (setupScript.setupRunPolicy === 'run-by-default')) ||
    setupScript.waitForSetupChoice !== null
  )
  const pickPlace = lockWith((worktreeId: string | null) =>
    pickLauncherPlace(composer, placement, worktreeId)
  )
  const main = placement.places.find((row) => row.isMainWorktree)
  const recent = placement.places.filter((row) => !row.isMainWorktree)
  const placeAction = (row: LauncherPlace): ActionSheetAction => ({
    id: row.worktreeId,
    label: launcherPlaceName(row, selectedRepoIsGit, t),
    checked: place?.worktreeId === row.worktreeId,
    renderIcon: () => <LauncherPlaceIcon place={row} isGit={selectedRepoIsGit} />,
    onPress: () => pickPlace(row.worktreeId)
  })
  const shownProjects = projectPickerItems.slice(0, MENU_PROJECTS)
  const allProjectsShown =
    projectPickerItems.length <= MENU_PROJECTS && groupPick.options.length === 0
  const sameNamedProjects =
    new Set(projectPickerItems.map(({ label }) => label)).size < projectPickerItems.length
  const dismissMenuThen = (act: () => void) => ({ closeBeforePress: true, onPress: act })

  const box: LauncherBoxModel = {
    text: prompt,
    onTextChange: setPrompt,
    takesText,
    dictation: args.dictation,
    placeholder: bot
      ? t('newWorkspace.launcher.messageBot', 'Message {{name}}', { name: bot.name })
      : terminal
        ? t('newWorkspace.launcher.terminalTakesNoTask', 'Opens a blank terminal')
        : bots.bots.length > 0
          ? t('newWorkspace.launcher.promptOrBot', 'Describe a task, or @ a bot')
          : t('newWorkspace.launcher.prompt', 'Describe a task'),
    mentioned:
      mentioned.length > 0
        ? {
            bots: mentioned,
            onPick: (botKey) => {
              setError('')
              bots.pick(botKey)
              setPrompt(withoutBotQuery(prompt))
            }
          }
        : null,
    project: bot
      ? null
      : {
          label:
            groupPick.pickedName ??
            selectedProject?.label ??
            t('components.newWorktreeProjectTargetFields.selectProject', 'Select a project'),
          badgeColor:
            groupPick.pickedName == null && selectedRepo
              ? getMobileWorkspaceRepoBadgeColor(selectedRepo)
              : null,
          menu: () => [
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
                      ...dismissMenuThen(() => addProject.open('choose', 'form'))
                    }
                  ]
                : []
              : [
                  {
                    label: t('newWorkspace.launcher.allProjects', 'All projects'),
                    icon: Search,
                    ...dismissMenuThen(() => openView('project'))
                  }
                ]
          ]
        },
    place:
      bot || (!selectedRepo && groupPick.pickedName == null)
        ? null
        : {
            label: placement.missing
              ? t('newWorkspace.launcher.placeGone', 'Choose a workspace')
              : place
                ? launcherPlaceName(place, selectedRepoIsGit, t)
                : typedName || newWorkspaceLabel,
            icon: <LauncherPlaceIcon place={place} isGit={selectedRepoIsGit} size={15} />,
            menu:
              placement.places.length > 0 || placement.missing
                ? () => [
                    [
                      {
                        id: 'new',
                        label: newWorkspaceLabel,
                        checked: startsNew,
                        icon: FolderPlus,
                        onPress: () => pickPlace(null)
                      },
                      ...(main ? [{ ...placeAction(main), status: launcherPlaceBranch(main) }] : [])
                    ],
                    recent.slice(0, MENU_PLACES).map(placeAction),
                    recent.length > MENU_PLACES
                      ? [
                          {
                            label: t('newWorkspace.launcher.allWorkspaces', 'All workspaces'),
                            icon: Search,
                            ...dismissMenuThen(() => openView('place'))
                          }
                        ]
                      : []
                  ]
                : null
          },
    runTarget:
      !bot && runTarget && (args.runTargetCount > 1 || runTarget.hostId !== LOCAL_EXECUTION_HOST_ID)
        ? {
            label: runTarget.label,
            icon: <HostKindIcon hostId={runTarget.hostId} size={15} />,
            onPress: !group && args.runTargetCount > 1 ? () => openView('runTarget') : undefined
          }
        : null,
    details:
      startsNew && (group || (groupPick.pickedName == null && selectedRepo))
        ? { changed: detailsChanged, onPress: () => openView('details') }
        : null,
    tags: startsNew
      ? [
          ...(composer.smartNameSelection
            ? [
                {
                  key: 'source',
                  label: composer.smartNameSelection.label,
                  onPress: () => openView('details'),
                  onRemove: args.clearSource
                }
              ]
            : []),
          // A kept note is shown, so it is never sent unseen.
          ...(note.trim() && !group
            ? [
                {
                  key: 'note',
                  label: t('newWorkspace.launcher.noteTag', 'Note: {{note}}', {
                    note: note.trim()
                  }),
                  onPress: () => openView('details'),
                  onRemove: () => setNote('')
                }
              ]
            : [])
        ]
      : [],
    setupAsk: setupAsks
      ? {
          command: setupScript.setupCommand ?? '',
          decision: setupScript.setupDecisionChoice,
          onDecide: lockWith(setupScript.setSetupDecisionChoice)
        }
      : null,
    // A folder has no branches or PRs, and a bot works in its own.
    // One source at a time: its tag's X brings this back.
    onAdd:
      bot || !args.takesSource || composer.smartNameSelection !== null ? null : args.openSource,
    agent: {
      label: bot
        ? bot.name
        : (agentNotice ??
          models.model?.label ??
          models.confirmingLabel ??
          agentSelection.selectedAgent.label),
      detail: bot ? bot.computer : models.effort?.label,
      icon: bot ? (
        <MobileBotAvatar avatar={mobileBotAvatarSource(bot.bot, bot.hostKey)} size={18} circular />
      ) : agentNotice ? null : (
        <LauncherAgentIcon agentId={agentSelection.selectedAgent.id} />
      ),
      disabled: !bot && args.sshBlocked && bots.bots.length === 0,
      onPress: () => openView('agent')
    },
    submit,
    menu,
    onMenuChange: (next) => {
      if (next) {
        setError('')
      }
      // The whole list says where each project is; the menu has only names.
      if (next === 'project' && sameNamedProjects) {
        openView('project')
        return
      }
      setMenu(next)
    }
  }

  return {
    box,
    submit,
    startsNew,
    agentNotice,
    sendingTask: busy && typed,
    shownError: bots.missing
      ? t(
          'newWorkspace.launcher.botGone',
          'That bot is no longer available. Choose who should do this.'
        )
      : bots.away
        ? t('projectAdmission.hostUnavailable', 'That computer isn’t reachable')
        : !bot && placement.missing
          ? t(
              'newWorkspace.launcher.placeGoneNotice',
              'That workspace is no longer there. Choose where to start.'
            )
          : args.error
  }
}
