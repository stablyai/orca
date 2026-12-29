import { useLayoutEffect, useState } from 'react'
import { getRepoSshConnectionId } from '../../../../../src/shared/execution-host/execution-host'
import { useDesktopDefaultWorktreeHost } from '../runtime/use-desktop-default-worktree-host'
import { shouldPreserveWorkspaceSourceOnRepoChange } from '../../../../../src/shared/new-workspace/workspace-source'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useNewWorktreeRuntimeCapabilities } from '../worktree-create-capability'
import { useHostDescriptor } from '../../../host-descriptors/host-descriptor-store'
import { isSameMobileWorkspaceRepo } from '../../../worktree/repositories/new-workspace-dialog-repo-selection'
import { useTakenWorkspaceNames } from '../runtime/use-taken-workspace-names'
import { BottomDrawerModalHost } from '../../../components/bottom-drawer/bottom-drawer-modal-host'
import type { MobileWorkspaceRepo, NewWorktreeModalProps } from '../forms/new-worktree-modal-types'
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
import { useGroupWorkspaceCreate } from './use-new-workspace-group-target'
import { resolveFormHost } from './new-workspace-form-host'
import {
  useModalLifecycle,
  useNewWorkspaceAvailability,
  useNewWorkspaceComposerState
} from './use-new-workspace-modal-state'
import { LauncherBox, LauncherMenus, useLauncherMenu } from '../../launcher/LauncherBox'
import { launcherBoxState } from '../../launcher/launcher-box-state'
import { LauncherDictationScope, useLauncherDictation } from '../../launcher/launcher-dictation'
import { closeLauncherTop, launcherNavigation } from '../../launcher/launcher-navigation'
import { LauncherSheets } from '../../launcher/LauncherSheets'
import { useLauncherRows } from '../../launcher/use-launcher-place'
import { useLauncher } from '../../launcher/use-launcher'
import { useClientState } from '../../../query/host-mutation'
import { useLauncherDraft } from '../../launcher/use-launcher-draft'
import { readAgentChoice } from '../../launcher/launcher-last-choice'

export function NewWorktreeModal(props: NewWorktreeModalProps) {
  // A reconnect swaps clients. Keep the form on the same host until the modal closes.
  return props.visible ? <NewWorktreeModalContent key={props.hostId} {...props} /> : null
}

function folderCreateTarget(launch: NonNullable<NewWorktreeModalProps['folderLaunch']>) {
  return {
    ...launch.submit,
    executionHostId: launch.executionHostId,
    parent: {
      parentWorkspace: launch.parentWorkspace,
      parentWorkspaceOrigin: 'manual' as const
    }
  }
}

function useLauncherRepositories(props: NewWorktreeModalProps) {
  const { hostId, visible, client: desktopClient, serverClients, folderLaunch } = props
  const draft = useLauncherDraft(
    hostId,
    visible,
    folderLaunch
      ? JSON.stringify([
          folderLaunch.executionHostId,
          folderLaunch.parentWorkspace,
          folderLaunch.repoId
        ])
      : ''
  )
  const [preferLast, setPreferLast] = useState(false)
  const startsThreads = !folderLaunch && props.onThreadStarted !== undefined
  const desktopDefaultHost = useDesktopDefaultWorktreeHost(hostId)
  const repoCatalog = useNewWorkspaceRepositories({
    client: desktopClient,
    serverClients,
    hostId,
    visible,
    preferLast: startsThreads && preferLast && draft.knownEmpty,
    defaultWorktreeHostId: desktopDefaultHost.defaultWorktreeHostId,
    initialRepo: folderLaunch && {
      id: folderLaunch.repoId,
      executionHostId: folderLaunch.executionHostId
    }
  })
  return { draft, startsThreads, desktopDefaultHost, repoCatalog, setPreferLast }
}

function useFormExecution(
  { hostId, visible }: NewWorktreeModalProps,
  formHost: ReturnType<typeof resolveFormHost>,
  repoCatalog: ReturnType<typeof useNewWorkspaceRepositories>,
  isGroup: boolean
) {
  const { client, repoServer } = formHost
  const { selectedRepo } = repoCatalog
  const repoRuntime = useNewWorktreeRuntimeCapabilities(client, visible)
  // The desktop's own run target is named for the desktop, whichever host the picked repo is on.
  const desktopPlatform = useHostDescriptor(hostId)?.platform ?? null
  const hostPlatform = repoServer ? desktopPlatform : repoRuntime.hostPlatform
  const selectedRepoConnectionId =
    isGroup || !selectedRepo ? null : getRepoSshConnectionId(selectedRepo)
  const executionTarget = useNewWorkspaceExecutionTarget({
    ...formHost,
    hostId,
    connectionId: selectedRepoConnectionId,
    repoId: isGroup ? undefined : selectedRepo?.id,
    ready: isGroup || repoCatalog.selectionSettled,
    visible
  })
  const setupScript = useNewWorkspaceSetupScript({
    client,
    selectedRepo: isGroup ? null : selectedRepo
  })
  return { repoRuntime, hostPlatform, selectedRepoConnectionId, executionTarget, setupScript }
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
    folderLaunch
  } = props
  const { cancel, onClose, onCreated, onStarted } = useModalLifecycle(props)
  const { draft, startsThreads, desktopDefaultHost, repoCatalog, setPreferLast } =
    useLauncherRepositories(props)
  const { note, setNote, prompt, setPrompt, settleDraft } = draft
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
  const [error, setError] = useState('')
  const desktopState = useClientState(desktopClient)
  const projectState = useClientState(client)
  const dictation = useLauncherDictation({
    awayDraft: draft.task,
    connState: desktopState,
    client: desktopClient,
    hostId,
    setPrompt,
    lockAutoSelection,
    setError
  })
  const { menu, setMenu, menuAnchors, typing } = useLauncherMenu()
  const runtime = useNewWorkspaceRuntimeContext(client, visible, hostId, repoServer, setPreferLast)
  desktopDefaultHost.observeDesktopRuntime(!repoServer, runtime)
  const { repoRuntime, hostPlatform, selectedRepoConnectionId, executionTarget, setupScript } =
    useFormExecution(props, formHost, repoCatalog, groupPick.pickedName !== null)
  const catalog = useLauncherRows({
    enabled: startsThreads && !group && groupPick.pickedName == null,
    desktopClient,
    hostId,
    hostCapabilities: props.hostCapabilities,
    repoServer,
    desktopRows: existingWorktrees,
    repo: selectedRepo
  })
  const { composer, hasManualSource, selectedRepoIsGit } = useNewWorkspaceComposerState({
    client,
    visible,
    selectedRepo,
    existingWorktrees: catalog.rows,
    group,
    folderLaunch,
    lockAutoSelection,
    onError: setError
  })
  const agentSelection = useNewWorkspaceAgentSelection({
    visible,
    runtimeSettings: runtime.runtimeSettings,
    detection: executionTarget.agentDetection,
    lastAgentId:
      draft.status === 'loaded' ? (readAgentChoice(draft.agentChoice)?.agent ?? null) : undefined
  })
  const launcher = useLauncher({
    ...formHost,
    hostId,
    desktopClient,
    catalog,
    serverClients,
    hostLabelById,
    desktopCapabilities: props.hostCapabilities,
    projectCapabilities: repoRuntime.hostCapabilities,
    settingsPending: runtime.settingsPending,
    savedModelLists: repoRuntime.savedModelLists,
    agentSelection,
    startsThreads,
    lockAutoSelection,
    lastVisit: dictation.busy ? null : repoCatalog.lastVisit,
    desktopRows: existingWorktrees,
    repo: selectedRepo,
    hasSource: hasManualSource,
    open: menu ?? navigation.drawerView,
    hostSettings: runtime.runtimeSettings,
    draft,
    hasUploadTarget: groupPick.pickedName !== null ? !!group : !!selectedRepo,
    connectionId: selectedRepoConnectionId,
    setError,
    onStarted
  })
  const { models, placement, bots, threadStart, agentBack, attachments } = launcher
  const hasOtherTarget =
    groupPick.options.length > 0 || groupPick.pickedName !== null || bots.pickedKey !== null
  const { existingWorktreePaths, retiredWorktreeNames } = useTakenWorkspaceNames(
    client,
    selectedRepo?.id,
    catalog.rows
  )
  const selection = useWorkspaceRepos(
    client,
    hostId,
    visible && groupPick.pickedName === null && !selectedRepoConnectionId ? selectedRepo : null,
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
    prompt: attachments.prompt,
    sessionOptions: models.sessionOptions,
    settleDraft,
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
    onCreated: (worktreeId, name, warning) => onCreated(worktreeId, name, warning, repoServer),
    onClose,
    folderLaunch: folderLaunch && folderCreateTarget(folderLaunch)
  })

  const groupCreate = useGroupWorkspaceCreate({
    group,
    name: composer.name,
    agent: agentSelection.selectedAgent.id,
    hostId,
    prompt: attachments.prompt,
    sessionOptions: models.sessionOptions,
    hostSettings: runtime.runtimeSettings,
    settleDraft,
    setError,
    onCreated,
    onClose
  })
  const {
    sourceAvailability,
    hostRepos,
    pasteRepos,
    projectPickerItems,
    selectedProject,
    runTargetPickerItems,
    shownRunTarget,
    needsSetupChoice,
    canCreate
  } = useNewWorkspaceAvailability({
    repos,
    repoServer,
    selectedRepo,
    selectedRepoIsGit,
    group,
    groupMissingName: groupPick.missingName,
    preferredHostId: desktopDefaultHost.preferredProjectHostId,
    hostPlatform,
    hostLabelById,
    runtime,
    repoRuntime,
    setupScript,
    agentCanCreate: agentSelection.canCreateWithAgent,
    groupCreating: groupCreate.creating,
    createBusy: createSubmit.creating,
    sshBlocked: executionTarget.sshGate.requiresConnection
  })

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

  const [submittingDraft, setSubmittingDraft] = useState(false)
  const { box, submit, startsNew, agentNotice, shownError } = launcherBoxState({
    t,
    prompt,
    setPrompt: lockWith(setPrompt),
    note,
    setNote,
    menu,
    setMenu: lockWith(setMenu),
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
    attachments,
    sourceAvailability,
    openSource: lockWith((page) => views.openSource('form', page)),
    sshBlocked: executionTarget.sshGate.requiresConnection,
    projectCapabilities: repoRuntime.hostCapabilities,
    reachable: { project: projectState === 'connected', desktop: desktopState === 'connected' },
    busy: createSubmit.creating || groupCreate.creating || threadStart.starting,
    canCreate,
    lockWith,
    error,
    setError,
    openView: lockWith(views.openView),
    clearSource: views.clearSource,
    pickRepo: (repo) => selectRepo(repo, true),
    submit: () => {
      setSubmittingDraft(Boolean(attachments.prompt || note))
      if (bots.bot || placement.place) {
        void threadStart.start()
      } else {
        void (group ? groupCreate.create() : createSubmit.create())
      }
    }
  })

  const sendingTask = submittingDraft && submit.busy
  const formInteractive = navigation.formSheetInteractive && !dictation.setup.shown
  const menuAvailable =
    menu === 'attach' ? !!box.attach : menu === 'place' ? !!box.place?.menu : !!box.project
  useLayoutEffect(() => {
    if (menu && !menuAvailable) {
      setMenu(null)
    }
  }, [menu, menuAvailable, setMenu])

  return (
    <BottomDrawerModalHost
      visible={visible}
      onRequestClose={() =>
        closeLauncherTop({
          navigation,
          addFlow: addProject.flow,
          closeMenu: menu ? () => setMenu(null) : null,
          dictation,
          agentBack,
          closeSource: views.closeSource,
          closeSetupTrust: createSubmit.closeSetupTrust,
          closeForm: sendingTask ? null : cancel
        })
      }
    >
      <LauncherDictationScope dictation={dictation} client={desktopClient}>
        <NewWorktreeFormSheet
          visible={navigation.formSheetVisible}
          interactive={formInteractive}
          draft={draft}
          loading={repoCatalog.loading && !hasOtherTarget}
          hasRepos={repos.length > 0 || hasOtherTarget}
          // A failed project read doesn't hide groups or a bot that can still be picked.
          loadError={hasOtherTarget ? null : repoCatalog.loadError}
          onMessageBot={bots.bots.length > 0 ? () => views.openView('agent') : null}
          onRetryLoad={repoCatalog.retryLoad}
          addFlow={isAddProjectView(navigation.formContentView) ? addProject.flow : null}
          onAddProject={addProject.available ? (way) => addProject.open(way, 'form') : null}
          ssh={
            !bots.recipient && selectedRepoConnectionId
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
          onClose={cancel}
        >
          {(below) => (
            <LauncherBox
              model={box}
              anchors={menuAnchors}
              active={formInteractive}
              typing={typing}
              below={below}
            />
          )}
        </NewWorktreeFormSheet>
      </LauncherDictationScope>
      <LauncherMenus model={box} anchors={menuAnchors} />

      <LauncherSheets
        visible={visible}
        navigation={navigation}
        views={views}
        composer={composer}
        note={note}
        setNote={setNote}
        setupScript={setupScript}
        repoSelection={selection}
        sshBlocked={executionTarget.sshGate.requiresConnection}
        openExternalUrl={openExternalUrl}
        submit={submit}
        startsNew={startsNew}
        projectPickerItems={projectPickerItems}
        selectedProject={selectedProject}
        selectedRepoIsGit={selectedRepoIsGit}
        addProject={addProject}
        onPickRepo={(repo) => selectRepo(repo, true)}
        launcher={launcher}
        agentSelection={agentSelection}
        agentNotice={agentNotice}
        lockWith={lockWith}
      />

      <NewWorktreeModalDrawers
        visible={visible}
        drawerView={navigation.drawerView}
        client={client}
        composer={composer}
        sourceAvailability={sourceAvailability}
        sourcePage={navigation.sourcePage}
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
