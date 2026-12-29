import type { useNewWorkspaceAddProject } from '../creation/modal/use-new-workspace-add-project'
import type { useNewWorktreeDrawerNavigation } from '../creation/modal/use-new-worktree-drawer-navigation'
import type { MobileWorkspaceRepo } from '../creation/forms/new-worktree-modal-types'
import type { useWorkspaceRepos } from '../creation/forms/WorkspaceRepoPicker'
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'
import type { useNewWorkspaceAgentSelection } from '../creation/runtime/use-new-workspace-agent-selection'
import type { useNewWorkspaceSetupScript } from '../creation/runtime/use-new-workspace-setup-script'
import type { NewWorkspaceProjectSearch } from '../creation/modal/use-new-workspace-project-choices'
import type { NewWorkspaceProjectOption } from '../source-selection/presentation/new-workspace-project-targets'
import type { MobileComposerSource } from '../source-selection/use-mobile-composer-source'
import type { LauncherBoxModel } from './LauncherBox'
import { LauncherDetailsSheet } from './LauncherDetailsSheet'
import { LauncherPickers } from './LauncherPickers'
import { pickLauncherPlace, type LauncherBoxArgs } from './launcher-box-choices'
import type { launcherNavigation } from './launcher-navigation'
import type { useLauncher } from './use-launcher'

/** The sheets the box opens: workspace settings, and the lists it picks from. */
export function LauncherSheets(props: {
  visible: boolean
  navigation: ReturnType<typeof useNewWorktreeDrawerNavigation>
  views: ReturnType<typeof launcherNavigation>
  composer: MobileComposerSource
  note: string
  setNote: (note: string) => void
  setupScript: ReturnType<typeof useNewWorkspaceSetupScript>
  repoSelection: ReturnType<typeof useWorkspaceRepos>
  sshBlocked: boolean
  openExternalUrl: (url: string) => void
  submit: LauncherBoxModel['submit']
  startsNew: boolean
  projectPickerItems: readonly NewWorkspaceProjectOption<MobileWorkspaceRepo>[]
  selectedProject: NewWorkspaceProjectOption<MobileWorkspaceRepo> | null
  projectSearch: NewWorkspaceProjectSearch
  selectedRepoIsGit: boolean
  addProject: Pick<ReturnType<typeof useNewWorkspaceAddProject>, 'available' | 'open' | 'groupPick'>
  onPickRepo: (repo: MobileWorkspaceRepo) => void
  launcher: Pick<ReturnType<typeof useLauncher>, 'models' | 'placement' | 'bots' | 'agentBack'>
  agentSelection: ReturnType<typeof useNewWorkspaceAgentSelection>
  agentNotice: string | undefined
  lockWith: LauncherBoxArgs['lockWith']
}) {
  const { visible, navigation, views, composer, setupScript, submit, addProject } = props
  const { selectedRepoIsGit, agentSelection, lockWith } = props
  const { models, placement, bots, agentBack } = props.launcher
  const { groupPick } = addProject
  const groupPicked = groupPick.pickedName !== null
  return (
    <>
      <LauncherDetailsSheet
        visible={navigation.detailsVisible}
        interactive={navigation.formContentView === 'details'}
        namesOnly={groupPicked}
        options={{
          composer,
          selectedRepoIsGit: selectedRepoIsGit && !groupPicked,
          note: props.note,
          setupCommand: setupScript.setupCommand,
          setupSource: setupScript.setupSource,
          setupRunPolicy: setupScript.setupRunPolicy,
          setupDecisionChoice: setupScript.setupDecisionChoice,
          runSetup: setupScript.runSetup,
          waitForSetup: setupScript.waitForSetup,
          onNoteChange: props.setNote,
          onSetupDecisionChange: lockWith(setupScript.setSetupDecisionChoice),
          onRunSetupChange: lockWith(setupScript.setRunSetup),
          onWaitForSetupChange: lockWith(setupScript.setWaitForSetup)
        }}
        repoSelection={props.repoSelection}
        sourceDisabled={props.sshBlocked}
        onOpenSource={() => views.openSource('details')}
        onClearSource={views.clearSource}
        onOpenExternalUrl={props.openExternalUrl}
        submit={{
          label: submit.label,
          enabled: submit.enabled && props.startsNew,
          busy: submit.busy,
          onPress: () => {
            // The box says how the create went.
            navigation.transitionDrawer('form')
            submit.onPress()
          }
        }}
        onClose={() => navigation.transitionDrawer('form')}
      />

      <LauncherPickers
        view={visible ? navigation.drawerView : 'form'}
        projectPickerItems={props.projectPickerItems}
        selectedProjectId={props.selectedProject?.id ?? null}
        projectSearch={props.projectSearch}
        groupPick={groupPick}
        onAddProject={addProject.available ? () => addProject.open('choose', 'project') : undefined}
        onPickRepo={props.onPickRepo}
        onPickGroup={(picked) => {
          // A group's workspace takes a name only: a source picked for a repo would show but not be sent.
          composer.handleClearSmartNameSelection()
          bots.pick(null)
          groupPick.pick(picked)
        }}
        placement={placement}
        selectedRepoIsGit={selectedRepoIsGit}
        onPickPlace={lockWith((worktreeId: string) =>
          pickLauncherPlace(composer, placement, worktreeId)
        )}
        agentPicker={agentSelection.picker}
        agentNotice={props.sshBlocked ? props.agentNotice : undefined}
        models={models}
        bots={bots}
        agentBack={agentBack}
        onPickAgent={lockWith((agent: NewWorktreeAgentOption, model?: string, effort?: string) => {
          bots.pick(null)
          agentSelection.selectAgent(agent)
          models.pick(agent.id, model, effort)
        })}
        onClose={() => navigation.transitionDrawer('form')}
      />
    </>
  )
}
