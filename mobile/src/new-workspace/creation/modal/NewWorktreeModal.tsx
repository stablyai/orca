import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useDesktopDefaultWorktreeHost } from '../runtime/use-desktop-default-worktree-host'
import { getComposerRepoWorktreeBranches } from '../../../../../src/shared/new-workspace/composer-branch-selection'
import { shouldPreserveWorkspaceSourceOnRepoChange } from '../../../../../src/shared/new-workspace/workspace-source'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { SmartModeAvailabilityInput } from '../../source-selection/mobile-smart-source-modes'
import { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { useNewWorktreeRuntimeCapabilities } from '../worktree-create-capability'
import { useWorktreeCreateBasePrefetch } from '../use-worktree-create-base-prefetch'
import { useHostDescriptor } from '../../../host-descriptors/host-descriptor-store'
import { isSameMobileWorkspaceRepo } from '../../../worktree/repositories/new-workspace-dialog-repo-selection'
import { useTakenWorkspaceNames } from '../runtime/use-taken-workspace-names'
import { BottomDrawerModalHost } from '../../../components/bottom-drawer/bottom-drawer-modal-host'
import type { MobileWorkspaceRepo, NewWorktreeModalProps } from '../forms/new-worktree-modal-types'
import {
  buildNewWorkspaceProjectOptions,
  buildNewWorkspaceRunTargetOptions,
  getNewWorkspaceRunTarget,
  getSelectedNewWorkspaceProjectOption
} from '../../source-selection/presentation/new-workspace-project-targets'
import { useWorkspaceRepos } from '../forms/WorkspaceRepoPicker'
import { NewWorktreeFormSheet } from '../forms/NewWorktreeFormSheet'
import { NewWorktreeModalDrawers } from './NewWorktreeModalDrawers'
import { useNewWorkspaceAgentSelection } from '../runtime/use-new-workspace-agent-selection'
import { useNewWorkspaceCreateSubmit } from '../runtime/use-new-workspace-create-submit'
import { useNewWorkspaceExecutionTarget } from '../runtime/use-new-workspace-execution-target'
import { useNewWorkspaceRepositories } from '../runtime/use-new-workspace-repositories'
import { useNewWorkspaceRuntimeContext } from '../runtime/use-new-workspace-runtime-context'
import { useNewWorkspaceSetupScript } from '../runtime/use-new-workspace-setup-script'
import {
  isAddProjectView,
  useNewWorktreeDrawerNavigation
} from './use-new-worktree-drawer-navigation'
import { useNewWorkspaceAddProject } from './use-new-workspace-add-project'
import { groupRunTarget, useGroupWorkspaceCreate } from './use-new-workspace-group-target'
import { resolveFormHost, formHostRepos } from './new-workspace-form-host'
import { LauncherBox, LauncherMenus, useLauncherMenu } from '../../launcher/LauncherBox'
import { LauncherDetailsSheet } from '../../launcher/LauncherDetailsSheet'
import { launcherBoxState, pickLauncherPlace } from '../../launcher/launcher-box-state'
import { LauncherDictationScope, useLauncherDictation } from '../../launcher/launcher-dictation'
import { closeLauncherTop, launcherNavigation } from '../../launcher/launcher-navigation'
import { LauncherPickers } from '../../launcher/LauncherPickers'
import { useLauncher } from '../../launcher/use-launcher'
import { useLauncherDraft } from '../../launcher/use-launcher-draft'
import type { NewWorktreeAgentOption } from '../runtime/new-worktree-agent-selection'

export function NewWorktreeModal(props: NewWorktreeModalProps) {
  // A reconnect swaps clients. Keep the form on the same host until the modal closes.
  return props.visible ? <NewWorktreeModalContent key={props.hostId} {...props} /> : null
}

function NewWorktreeModalContent(props: NewWorktreeModalProps) {
  const t = useMobileTranslation()
  const {
    visible,
    client: desktopClient,
    serverClients,
    hostId,
    hostLabelById,
    existingWorktrees,
    openExternalUrl,
    onCreated,
    onClose,
    folderLaunch
  } = props
  const desktopDefaultHost = useDesktopDefaultWorktreeHost(hostId)
  const repoCatalog = useNewWorkspaceRepositories({
    client: desktopClient,
    serverClients,
    hostId,
    visible,
    defaultWorktreeHostId: desktopDefaultHost.defaultWorktreeHostId,
    initialRepo: folderLaunch && {
      id: folderLaunch.repoId,
      executionHostId: folderLaunch.executionHostId
    }
  })
  const { repos, selectedRepo, lockAutoSelection, lockWith } = repoCatalog
  const navigation = useNewWorktreeDrawerNavigation(visible)
  // A folder's form adds to that folder's repos only, so it offers no new project.
  const addProject = useNewWorkspaceAddProject({
    visible: visible && !folderLaunch,
    client: desktopClient,
    hostId,
    hostCapabilities: folderLaunch ? undefined : props.hostCapabilities,
    serverClients,
    hostLabelById,
    // An added project is picked as a picker pick is, dropping a source from another repo.
    admitRepo: (repo, executionHost) =>
      selectRepo(repoCatalog.admitRepo(repo, executionHost), true),
    relist: repoCatalog.relist,
    repos: repoCatalog.allRepos,
    drawerView: navigation.formContentView,
    transitionDrawer: navigation.transitionDrawer
  })
  const { groupPick } = addProject
  // A picked group's workspace opens its folder on the group's computer: a name, no source, no repo setup.
  const group = groupPick.selected
  const formHost = resolveFormHost({ group, selectedRepo, serverClients, desktopClient })
  const { repoServer, client } = formHost
  const { note, setNote, prompt, setPrompt, clearSentPrompt } = useLauncherDraft(hostId, visible)
  const [error, setError] = useState('')
  const dictation = useLauncherDictation({
    client: desktopClient,
    hostId,
    setPrompt,
    onSpoken: lockAutoSelection,
    setError
  })
  const { menu, setMenu, menuAnchors } = useLauncherMenu()
  const runtime = useNewWorkspaceRuntimeContext(client, visible, hostId, repoServer)
  desktopDefaultHost.observeDesktopRuntime(!repoServer, runtime)
  const repoRuntime = useNewWorktreeRuntimeCapabilities(client, visible)
  // The desktop's own run target is named for the desktop, whichever host the picked repo is on.
  const desktopPlatform = useHostDescriptor(hostId)?.platform ?? null
  const hostPlatform = repoServer ? desktopPlatform : repoRuntime.hostPlatform
  const selectedRepoConnectionId = group ? null : (selectedRepo?.connectionId ?? null)
  const executionTarget = useNewWorkspaceExecutionTarget({
    ...formHost,
    hostId,
    connectionId: selectedRepoConnectionId,
    repoId: group ? undefined : selectedRepo?.id,
    ready: group != null || repoCatalog.selectionSettled,
    visible
  })
  const setupScript = useNewWorkspaceSetupScript({
    client,
    selectedRepo: group ? null : selectedRepo
  })
  const selectedRepoWorktreeBranches = useMemo(
    () => getComposerRepoWorktreeBranches(existingWorktrees ?? [], selectedRepo?.id ?? null),
    [existingWorktrees, selectedRepo]
  )
  const composer = useMobileComposerSource({
    client,
    selectedRepoId: selectedRepo?.id ?? null,
    worktreeBranches: selectedRepoWorktreeBranches,
    onError: setError
  })
  const hasManualSource = Boolean(group || composer.createSelection || composer.resolvingBase)
  useLayoutEffect(() => {
    if (hasManualSource) {
      lockAutoSelection()
    }
  }, [hasManualSource, lockAutoSelection])
  // The folder's name, seeded once per opening; the user's edits stand.
  const seededFolderName = useRef(false)
  useEffect(() => {
    if (folderLaunch && !seededFolderName.current) {
      seededFolderName.current = true
      composer.setName(folderLaunch.name)
    }
  }, [composer, folderLaunch])
  const selectedRepoIsGit = selectedRepo ? selectedRepo.kind !== 'folder' : true
  useWorktreeCreateBasePrefetch({
    client: visible ? client : null,
    repoId: selectedRepo?.id ?? null,
    repoIsGit: selectedRepoIsGit,
    selection: composer.createSelection
  })
  const agentSelection = useNewWorkspaceAgentSelection({
    visible,
    runtimeSettings: runtime.runtimeSettings,
    detection: executionTarget.agentDetection
  })
  const launcher = useLauncher({
    hostId,
    client,
    desktopClient,
    hostCapabilities: props.hostCapabilities,
    executionHostId: formHost.executionHostId,
    savedModelLists: repoRuntime.savedModelLists,
    repoServer,
    agents: agentSelection.picker.options,
    selectedAgent: agentSelection.selectedAgent,
    startsThreads: !folderLaunch && props.onThreadStarted !== undefined,
    offersPlaces: !group && groupPick.pickedName == null,
    desktopRows: existingWorktrees,
    repo: selectedRepo,
    repoIsGit: selectedRepoIsGit,
    hasSource: hasManualSource,
    hostSettings: runtime.runtimeSettings,
    prompt,
    onPromptSent: clearSentPrompt,
    setError,
    onStarted: (thread, executionHost) => {
      onClose()
      props.onThreadStarted?.(thread, executionHost)
    }
  })
  const { models, placement, bots, threadStart } = launcher
  const { existingWorktreePaths, retiredWorktreeNames } = useTakenWorkspaceNames(
    client,
    selectedRepo?.id,
    existingWorktrees
  )
  const selection = useWorkspaceRepos(
    client,
    hostId,
    visible && !group && !selectedRepoConnectionId ? selectedRepo : null,
    repoRuntime.taskFoldersSupported,
    composer.createSelection,
    lockAutoSelection
  )
  const createSubmit = useNewWorkspaceCreateSubmit({
    repoChoices: selection.params,
    client,
    hostId,
    repos: repoCatalog.allRepos,
    selectedRepo: groupPick.pickedName != null ? null : selectedRepo,
    selectedAgent: agentSelection.selectedAgent,
    setSelectedAgent: agentSelection.setSelectedAgent,
    setAgentOverridden: agentSelection.setAgentOverridden,
    runtimeSettings: runtime.runtimeSettings,
    setRuntimeSettings: runtime.setRuntimeSettings,
    detectedAgentIds: executionTarget.agentDetection.ids,
    sshGate: executionTarget.sshGate,
    composer,
    note,
    prompt,
    sessionOptions: models.sessionOptions,
    onPromptSent: clearSentPrompt,
    existingWorktreePaths,
    retiredWorktreeNames,
    setupCommand: setupScript.setupCommand,
    setupRunPolicy: setupScript.setupRunPolicy,
    setupDecisionChoice: setupScript.setupDecisionChoice,
    runSetup: setupScript.runSetup,
    setupWait: setupScript.waitForSetupChoice,
    trustedOrcaHooks: runtime.trustedOrcaHooks,
    setTrustedOrcaHooks: runtime.setTrustedOrcaHooks,
    getWorktreeCreateCutoverSupport: repoRuntime.getWorktreeCreateCutoverSupport,
    getBranchIntentSupport: repoRuntime.getBranchIntentSupport,
    getAgentLaunchSupport: repoRuntime.getAgentLaunchSupport,
    transitionDrawer: navigation.transitionDrawer,
    setError,
    onCreated: (worktreeId, name, warning) => {
      // A note typed in a reopened form while this create ran is not the one it sent.
      setNote((current) => (current === note ? '' : current))
      onCreated(worktreeId, name, warning, repoServer)
    },
    onClose,
    ...(folderLaunch
      ? {
          folderLaunch: {
            ...folderLaunch.submit,
            executionHostId: folderLaunch.executionHostId,
            parent: {
              parentWorkspace: folderLaunch.parentWorkspace,
              parentWorkspaceOrigin: 'manual' as const
            }
          }
        }
      : {})
  })

  const groupCreate = useGroupWorkspaceCreate({
    group,
    name: composer.name,
    agent: agentSelection.selectedAgent.id,
    hostId,
    prompt,
    sessionOptions: models.sessionOptions,
    hostSettings: runtime.runtimeSettings,
    onPromptSent: clearSentPrompt,
    setError,
    onCreated,
    onClose
  })
  const sourceAvailability: SmartModeAvailabilityInput = {
    textOnly: group != null || (selectedRepo != null && !selectedRepoIsGit),
    tasksSupported: repoRuntime.tasksSupported,
    hasRepo: selectedRepo != null,
    githubAvailable: runtime.availableProviders.includes('github'),
    gitlabAvailable: runtime.availableProviders.includes('gitlab'),
    linearAvailable: runtime.availableProviders.includes('linear'),
    jiraAvailable: runtime.jiraConnection.connected && runtime.availableProviders.includes('jira')
  }
  const { hostRepos, pasteRepos } = useMemo(
    () => formHostRepos(repos, repoServer),
    [repos, repoServer]
  )
  const { preferredProjectHostId } = desktopDefaultHost
  const projectPickerItems = useMemo(
    () => buildNewWorkspaceProjectOptions(repos, preferredProjectHostId, t, hostLabelById),
    [hostLabelById, preferredProjectHostId, repos, t]
  )
  const selectedProject = getSelectedNewWorkspaceProjectOption(projectPickerItems, selectedRepo)
  const selectedProjectId = selectedProject?.id ?? null
  const runTargetPickerItems = useMemo(
    () => buildNewWorkspaceRunTargetOptions(repos, selectedRepo, t, hostPlatform, hostLabelById),
    [hostLabelById, hostPlatform, repos, selectedRepo, t]
  )
  const selectedRunTarget = selectedRepo
    ? getNewWorkspaceRunTarget(selectedRepo, t, hostPlatform, hostLabelById)
    : null
  const shownRunTarget = group
    ? groupRunTarget(group, t, hostPlatform, hostLabelById)
    : selectedRunTarget
  const needsSetupChoice = Boolean(setupScript.setupCommand) && setupScript.setupRunPolicy === 'ask'
  const canCreate =
    agentSelection.canCreateWithAgent &&
    (group
      ? !groupCreate.creating
      : selectedRepo != null &&
        !createSubmit.creating &&
        !executionTarget.sshGate.requiresConnection &&
        (!needsSetupChoice || setupScript.setupDecisionChoice != null) &&
        !groupPick.missingName)

  const views = launcherNavigation({ navigation, placement, composer, setError })

  function selectRepo(repo: MobileWorkspaceRepo, clearRepoScopedSource: boolean): void {
    groupPick.clear()
    bots.pick(null)
    const repoChanged = !selectedRepo || !isSameMobileWorkspaceRepo(repo, selectedRepo)
    repoCatalog.setSelectedRepo(repo)
    if (
      clearRepoScopedSource &&
      repoChanged &&
      !shouldPreserveWorkspaceSourceOnRepoChange(composer.linkedWorkItem)
    ) {
      composer.handleClearSmartNameSelection()
    }
  }

  const { box, submit, startsNew, agentNotice, shownError, sendingTask } = launcherBoxState({
    t,
    prompt,
    setPrompt: lockWith(setPrompt),
    note,
    setNote,
    menu,
    setMenu,
    composer,
    dictation,
    agentSelection,
    models,
    placement,
    bots,
    groupPick,
    addProject,
    setupScript,
    needsSetupChoice,
    reposChanged: selection.params !== undefined,
    projectPickerItems,
    selectedProject,
    selectedRepo,
    selectedRepoIsGit,
    runTarget: shownRunTarget,
    runTargetCount: runTargetPickerItems.length,
    takesSource: selectedRepo !== null && !sourceAvailability.textOnly,
    sshBlocked: executionTarget.sshGate.requiresConnection,
    reachable: { project: client !== null, desktop: desktopClient !== null },
    busy: createSubmit.creating || groupCreate.creating || threadStart.starting,
    canCreate,
    lockWith,
    error,
    setError,
    openView: views.openView,
    openSource: () => views.openSource('form'),
    clearSource: views.clearSource,
    pickRepo: (repo) => selectRepo(repo, true),
    submit: () => {
      if (bots.bot || placement.place) {
        void threadStart.start()
      } else {
        void (group ? groupCreate.create() : createSubmit.create())
      }
    }
  })

  return (
    <BottomDrawerModalHost
      visible={visible}
      onRequestClose={() =>
        closeLauncherTop({
          navigation,
          addFlow: addProject.flow,
          closeMenu: menu ? () => setMenu(null) : null,
          dictation,
          closeSource: views.closeSource,
          closeSetupTrust: createSubmit.closeSetupTrust,
          closeForm: sendingTask ? null : onClose
        })
      }
    >
      <LauncherDictationScope dictation={dictation} client={desktopClient}>
        <NewWorktreeFormSheet
          visible={navigation.formSheetVisible}
          interactive={navigation.formSheetInteractive}
          loading={repoCatalog.loading}
          hasRepos={repos.length > 0 || groupPick.options.length > 0 || bots.bot !== null}
          // A failed project read doesn't hide groups or a bot that can still be picked.
          loadError={groupPick.options.length > 0 || bots.bot ? null : repoCatalog.loadError}
          onMessageBot={bots.bots.length > 0 ? () => views.openView('agent') : null}
          onRetryLoad={repoCatalog.retryLoad}
          addFlow={isAddProjectView(navigation.formContentView) ? addProject.flow : null}
          onAddProject={addProject.available ? (way) => addProject.open(way, 'form') : null}
          ssh={
            !bots.bot && selectedRepoConnectionId
              ? {
                  repoName:
                    selectedRepo?.displayName ??
                    t('components.newWorktreeModal.remoteRepository', 'Remote repository'),
                  gate: executionTarget.sshGate,
                  onConnect: lockWith(() => void executionTarget.connect())
                }
              : null
          }
          runTarget={shownRunTarget}
          notice={startsNew ? composer.forkPushWarning : null}
          error={shownError}
          sendingTask={sendingTask}
          menuOpen={menu !== null}
          listening={dictation.busy}
          onClose={onClose}
        >
          <LauncherBox model={box} anchors={menuAnchors} active={navigation.formSheetInteractive} />
        </NewWorktreeFormSheet>
      </LauncherDictationScope>
      <LauncherMenus model={box} anchors={menuAnchors} />

      <LauncherDetailsSheet
        visible={navigation.detailsVisible}
        interactive={navigation.formContentView === 'details'}
        namesOnly={group !== null}
        options={{
          composer,
          selectedRepoIsGit: selectedRepoIsGit && !group,
          note,
          setupCommand: setupScript.setupCommand,
          setupSource: setupScript.setupSource,
          setupRunPolicy: setupScript.setupRunPolicy,
          setupDecisionChoice: setupScript.setupDecisionChoice,
          runSetup: setupScript.runSetup,
          waitForSetup: setupScript.waitForSetup,
          onNoteChange: setNote,
          onSetupDecisionChange: lockWith(setupScript.setSetupDecisionChoice),
          onRunSetupChange: lockWith(setupScript.setRunSetup),
          onWaitForSetupChange: lockWith(setupScript.setWaitForSetup)
        }}
        repoSelection={selection}
        sourceDisabled={executionTarget.sshGate.requiresConnection}
        onOpenSource={() => views.openSource('details')}
        onClearSource={views.clearSource}
        onOpenExternalUrl={openExternalUrl}
        submit={{
          label: submit.label,
          enabled: submit.enabled && startsNew,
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
        projectPickerItems={projectPickerItems}
        selectedProjectId={selectedProjectId}
        groupPick={groupPick}
        onAddProject={addProject.available ? () => addProject.open('choose', 'project') : undefined}
        onPickRepo={(repo) => selectRepo(repo, true)}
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
        agentNotice={executionTarget.sshGate.requiresConnection ? agentNotice : undefined}
        models={models}
        bots={bots}
        onPickAgent={lockWith((agent: NewWorktreeAgentOption, model?: string, effort?: string) => {
          bots.pick(null)
          agentSelection.selectAgent(agent)
          models.pick(agent.id, model, effort)
        })}
        onClose={() => navigation.transitionDrawer('form')}
      />

      <NewWorktreeModalDrawers
        visible={visible}
        drawerView={navigation.drawerView}
        client={client}
        composer={composer}
        sourceAvailability={sourceAvailability}
        selectedRepo={selectedRepo}
        repos={hostRepos}
        pasteRepos={pasteRepos}
        jiraSiteId={runtime.jiraConnection.selection}
        jiraSites={runtime.jiraConnection.sites}
        sshReady={!executionTarget.sshGate.requiresConnection}
        runTargetPickerItems={runTargetPickerItems}
        setupTrustPrompt={createSubmit.setupTrustPrompt}
        creating={createSubmit.creating}
        onSourceRepoChange={(repo) => selectRepo(repo, false)}
        onRepoChange={(repo) => selectRepo(repo, true)}
        onRunTargetChange={(repo) => {
          desktopDefaultHost.recordPickedRepo(repo)
          selectRepo(repo, true)
        }}
        onTransitionToForm={() => navigation.transitionDrawer('form')}
        onCloseSource={views.closeSource}
        onApproveSetupTrust={(alwaysTrust) => void createSubmit.approveSetupTrust(alwaysTrust)}
        onSkipSetupTrust={createSubmit.skipSetupTrust}
        onCloseSetupTrust={createSubmit.closeSetupTrust}
      />
    </BottomDrawerModalHost>
  )
}
