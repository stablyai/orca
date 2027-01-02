import { useLayoutEffect, useState } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useTakenWorkspaceNames } from '../runtime/use-taken-workspace-names'
import { BottomDrawerModalHost } from '../../../components/bottom-drawer/bottom-drawer-modal-host'
import type { MobileWorkspaceRepo, NewWorktreeModalProps } from '../forms/new-worktree-modal-types'
import { useWorkspaceRepos } from '../forms/WorkspaceRepoPicker'
import { NewWorktreeFormSheet } from '../forms/NewWorktreeFormSheet'
import { NewWorktreeModalDrawers } from './NewWorktreeModalDrawers'
import { useNewWorkspaceCreateSubmit } from '../runtime/use-new-workspace-create-submit'
import {
  isAddProjectView,
  useNewWorktreeDrawerNavigation
} from './use-new-worktree-drawer-navigation'
import { useGroupWorkspaceCreate } from './use-new-workspace-group-target'
import { useModalLifecycle, useNewWorkspaceAvailability } from './use-new-workspace-modal-state'
import { useRouteOffline } from '../../../components/host-connection/RouteOfflineBanner'
import { LauncherBox, LauncherMenus } from '../../launcher/LauncherBox'
import { useLauncherFrame } from '../../launcher/launcher-frame'
import { launcherBoxState } from '../../launcher/launcher-box-state'
import { LauncherDictationScope } from '../../launcher/launcher-dictation'
import { closeLauncherTop, launcherNavigation } from '../../launcher/launcher-navigation'
import { LauncherSheets } from '../../launcher/LauncherSheets'
import { useLauncherRepositories, useLauncherTarget } from './use-launcher-target'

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

function NewWorktreeModalContent(props: NewWorktreeModalProps) {
  const t = useMobileTranslation()
  const {
    visible,
    client: desktopClient,
    hostId,
    hostLabelById,
    openExternalUrl,
    folderLaunch
  } = props
  const machine = useLauncherFrame()?.machine
  const repositories = useLauncherRepositories(props)
  const { draft, repoCatalog } = repositories
  const { note, setNote, prompt, settleDraft } = draft
  const { cancel, send, sendAndLeave, onClose, onCreated, onStarted } = useModalLifecycle(
    props,
    draft
  )
  const { repos, selectedRepo, lockAutoSelection, lockWith } = repoCatalog
  const navigation = useNewWorktreeDrawerNavigation(visible)
  const {
    addProject,
    formHost,
    error,
    setError,
    desktopState,
    projectState,
    dictation,
    menus,
    runtime,
    execution,
    catalog,
    composer,
    selectedRepoIsGit,
    agentSelection,
    launcher,
    selectRepo
  } = useLauncherTarget(props, repositories, navigation, onStarted)
  const { groupPick } = addProject
  const group = groupPick.selected
  const { repoServer, client } = formHost
  const { menu, setMenu, menuAnchors, typing } = menus
  const { repoRuntime, hostPlatform, selectedRepoConnectionId, executionTarget, setupScript } =
    execution
  const { models, placement, bots, threadStart, agentBack, attachments } = launcher
  const hasOtherTarget =
    groupPick.options.length > 0 || groupPick.pickedName !== null || bots.pickedKey !== null
  const waitingForProjects = !hasOtherTarget && repos.length === 0
  const offline = useRouteOffline({ hostId })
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
  const projectHostId = selectedRepo && getRepoExecutionHostId(selectedRepo)
  const remoteHostName =
    projectHostId && projectHostId !== LOCAL_EXECUTION_HOST_ID
      ? hostLabelById?.get(projectHostId)
      : undefined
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
    draftKey: draft.task.key,
    send:
      send &&
      ((withPrompt, project) =>
        send(withPrompt, composer.snapshot(), {
          project,
          executionHost: repoServer,
          computer: remoteHostName
        })),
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
    send: send && ((withPrompt, place) => send(withPrompt, composer.snapshot(), place, false)),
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
    projectSearch,
    runTargetPickerItems,
    shownRunTarget,
    localRepo,
    needsSetupChoice,
    canCreate
  } = useNewWorkspaceAvailability({
    repos,
    repoServer,
    selectedRepo,
    selectedRepoIsGit,
    group,
    groupMissingName: groupPick.missingName,
    preferredHostId: repositories.runHost,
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

  function pickRunTarget(repo: MobileWorkspaceRepo) {
    draft.setRunHost(getRepoExecutionHostId(repo))
    selectRepo(repo, true)
  }
  const views = launcherNavigation({ navigation, placement, composer, setError })

  const [submittingDraft, setSubmittingDraft] = useState(false)
  const { box, submit, startsNew, agentNotice, shownError } = launcherBoxState({
    t,
    prompt,
    setPrompt: repositories.editPrompt,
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
    localRepo,
    runTarget: shownRunTarget,
    runTargets: runTargetPickerItems,
    pickRunTarget,
    installationByServer: props.installationByServer,
    attachments,
    sourceAvailability,
    openSource: lockWith((page) => views.openSource('form', page)),
    sshBlocked: executionTarget.sshGate.requiresConnection,
    projectCapabilities: repoRuntime.hostCapabilities,
    reachable: { project: projectState === 'connected', desktop: desktopState === 'connected' },
    busy:
      !!machine?.switching || createSubmit.creating || groupCreate.creating || threadStart.starting,
    canCreate,
    lockWith,
    error: error || draft.notice,
    setError,
    openView: lockWith(views.openView),
    clearSource: views.clearSource,
    pickRepo: (repo) => selectRepo(repo, true),
    submit: () => {
      draft.clearNotice()
      setSubmittingDraft(Boolean(attachments.prompt || note))
      if (bots.bot || placement.place) {
        void threadStart.start()
      } else {
        void (group ? groupCreate.create() : createSubmit.create())
      }
    }
  })

  const sendingTask =
    submittingDraft && submit.busy && !threadStart.starting && !createSubmit.preparing
  const close = () => {
    if (!threadStart.leave(sendAndLeave) && !createSubmit.leave()) {
      cancel()
    }
  }
  const formInteractive =
    !machine?.switching && navigation.formSheetInteractive && !dictation.setup.shown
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
          closeMenu: machine?.open ? machine.onClose : menu ? () => setMenu(null) : null,
          dictation,
          agentBack,
          closeSource: views.closeSource,
          closeSetupTrust: createSubmit.closeSetupTrust,
          closeForm: sendingTask || machine?.switching ? null : close
        })
      }
    >
      <LauncherDictationScope dictation={dictation} client={desktopClient}>
        <NewWorktreeFormSheet
          hostId={hostId}
          visible={navigation.formSheetVisible}
          interactive={formInteractive}
          draft={draft}
          loading={repoCatalog.loading && !hasOtherTarget}
          away={offline.state !== null}
          hasRepos={repos.length > 0 || hasOtherTarget}
          // A failed project read doesn't hide groups or a bot that can still be picked.
          loadError={hasOtherTarget ? null : repoCatalog.loadError}
          onMessageBot={bots.bots.length > 0 ? () => views.openView('agent') : null}
          onRetryLoad={repoCatalog.retryLoad}
          onWithoutProject={groupPick.startWithoutProject}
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
          onClose={close}
        >
          {(below) => (
            <LauncherBox
              model={box}
              waitingForProjects={waitingForProjects}
              loadingProjects={repoCatalog.loading}
              offline={machine ? { ...offline, hostName: machine.label } : offline}
              anchors={menuAnchors}
              active={formInteractive}
              typing={typing}
              below={below}
            />
          )}
        </NewWorktreeFormSheet>
      </LauncherDictationScope>
      <LauncherMenus model={box} anchors={menuAnchors} />

      {navigation.mountPickers && (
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
          projectSearch={projectSearch}
          selectedRepoIsGit={selectedRepoIsGit}
          addProject={addProject}
          onPickRepo={(repo, hostChosen) =>
            hostChosen ? pickRunTarget(repo) : selectRepo(repo, true)
          }
          launcher={launcher}
          agentSelection={agentSelection}
          agentNotice={agentNotice}
          lockWith={lockWith}
        />
      )}

      {navigation.mountDrawers && (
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
          linearWorkspaceId={runtime.linearWorkspaceId}
          jiraSiteId={runtime.jiraConnection.selection}
          jiraSites={runtime.jiraConnection.sites}
          sshReady={!executionTarget.sshGate.requiresConnection}
          runTargetPickerItems={runTargetPickerItems}
          setupTrustPrompt={createSubmit.setupTrustPrompt}
          creating={createSubmit.creating}
          onSourceRepoChange={(repo) => selectRepo(repo, false)}
          onRepoChange={(repo) => selectRepo(repo, true)}
          onRunTargetChange={pickRunTarget}
          onTransitionToForm={() => navigation.transitionDrawer('form')}
          onCloseSource={views.closeSource}
          onApproveSetupTrust={(alwaysTrust) => void createSubmit.approveSetupTrust(alwaysTrust)}
          onSkipSetupTrust={createSubmit.skipSetupTrust}
          onCloseSetupTrust={createSubmit.closeSetupTrust}
        />
      )}
    </BottomDrawerModalHost>
  )
}
