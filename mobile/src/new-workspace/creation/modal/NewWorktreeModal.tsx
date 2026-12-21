import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNewWorktreeAgentAccount } from './use-new-worktree-agent-account'
import { folderLaunchCreateArgs } from '../runtime/new-workspace-folder-launch'
import { Keyboard } from 'react-native'
import { useDesktopDefaultWorktreeHost } from '../runtime/use-desktop-default-worktree-host'
import { getComposerRepoWorktreeBranches } from '../../../../../src/shared/new-workspace/composer-branch-selection'
import { getProjectIdentityKey } from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import { shouldPreserveWorkspaceSourceOnRepoChange } from '../../../../../src/shared/new-workspace/workspace-source'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { SmartModeAvailabilityInput } from '../../source-selection/mobile-smart-source-modes'
import { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { useNewWorktreeRuntimeCapabilities } from '../worktree-create-capability'
import { useWorktreeCreateBasePrefetch } from '../use-worktree-create-base-prefetch'
import { useHostDescriptor } from '../../../host-descriptors/host-descriptor-store'
import { isSameMobileWorkspaceRepo } from '../../../worktree/repositories/new-workspace-dialog-repo-selection'
import {
  buildRetiredWorktreeNamesRefreshKey,
  useRetiredWorktreeNames
} from '../../../worktree/catalog/use-retired-worktree-names'
import { durableDraftRowKey } from '../../../drafts/durable-draft-rows'
import { useDurableDraftField } from '../../../drafts/durable-draft-fields'
import { BottomDrawerModalHost } from '../../../components/bottom-drawer/bottom-drawer-modal-host'
import {
  getMobileWorkspaceRepoBadgeColor,
  type MobileWorkspaceRepo,
  type NewWorktreeModalProps
} from '../forms/new-worktree-modal-types'
import {
  buildNewWorkspaceProjectOptions,
  buildNewWorkspaceRunTargetOptions,
  getNewWorkspaceRunTarget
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

export function NewWorktreeModal(props: NewWorktreeModalProps) {
  // Remount fresh form before paint per committed opening. Use state, not render-mutated ref counter: react-freeze may discard opening renders.
  const [session, setSession] = useState({ openEpoch: 0, visible: props.visible })
  if (session.visible !== props.visible) {
    setSession({
      openEpoch: props.visible ? session.openEpoch + 1 : session.openEpoch,
      visible: props.visible
    })
  }

  // Key by host, not client: reconnect swaps RpcClient without ending form session and must not erase picked source. Client-scoped hooks discard superseded responses.
  return <NewWorktreeModalContent key={`${session.openEpoch}:${props.hostId}`} {...props} />
}

function NewWorktreeModalContent(props: NewWorktreeModalProps) {
  const t = useMobileTranslation()
  const {
    visible,
    client: desktopClient,
    serverClients,
    hostId,
    hostLabelById,
    existingWorktreePaths,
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
  // Kept per desktop until a create succeeds, and read only once the form shows. The host is in the key
  // because the tablet sidebar's native host list has no shell to bind it.
  const noteKey = visible ? durableDraftRowKey('workspaceCreate', '', hostId ?? '') : null
  const [note, setNote] = useDurableDraftField(noteKey, 'note')
  const [error, setError] = useState('')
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
  // A kept note opens Options until the user folds them, so it isn't sent unseen.
  const [noteOptions, setNoteOptions] = useState<'closed' | 'open' | 'folded'>('closed')
  if (note && noteOptions === 'closed') {
    setNoteOptions('open')
  }
  const showOptions = setupScript.showAdvanced || noteOptions === 'open'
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
  // Worker accounts (#9496): only a worktree on the desktop itself can be pinned to its accounts.
  const agentAccount = useNewWorktreeAgentAccount(
    props,
    agentSelection.selectedAgent.id,
    !repoServer && !selectedRepoConnectionId
  )
  const retiredNamesRefreshKey = useMemo(
    () => buildRetiredWorktreeNamesRefreshKey(existingWorktreePaths),
    [existingWorktreePaths]
  )
  const retiredWorktreeNames = useRetiredWorktreeNames(
    client,
    selectedRepo?.id,
    retiredNamesRefreshKey
  )
  const selection = useWorkspaceRepos(
    visible,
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
    accountPins: agentAccount?.accountPins,
    setSelectedAgent: agentSelection.setSelectedAgent,
    setAgentOverridden: agentSelection.setAgentOverridden,
    runtimeSettings: runtime.runtimeSettings,
    setRuntimeSettings: runtime.setRuntimeSettings,
    detectedAgentIds: executionTarget.agentDetection.ids,
    sshGate: executionTarget.sshGate,
    composer,
    note,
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
    ...folderLaunchCreateArgs(folderLaunch)
  })

  const groupCreate = useGroupWorkspaceCreate({
    group,
    name: composer.name,
    agent: agentSelection.selectedAgent.id,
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
  const projectPickerItems = useMemo(
    () => buildNewWorkspaceProjectOptions(repos, desktopDefaultHost.preferredProjectHostId, t),
    [desktopDefaultHost.preferredProjectHostId, repos, t]
  )
  const selectedProjectId = selectedRepo ? getProjectIdentityKey(selectedRepo) : null
  const selectedProject =
    projectPickerItems.find((project) => project.id === selectedProjectId) ?? null
  const runTargetPickerItems = useMemo(
    () =>
      buildNewWorkspaceRunTargetOptions(repos, selectedProjectId, t, hostPlatform, hostLabelById),
    [hostLabelById, hostPlatform, repos, selectedProjectId, t]
  )
  const selectedRunTarget = selectedRepo
    ? getNewWorkspaceRunTarget(selectedRepo, t, hostPlatform, hostLabelById)
    : null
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

  function openPicker(view: 'project' | 'runTarget' | 'agent' | 'account'): void {
    Keyboard.dismiss()
    navigation.transitionDrawer(view)
  }

  function selectRepo(repo: MobileWorkspaceRepo, clearRepoScopedSource: boolean): void {
    groupPick.clear()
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

  function requestClose(): void {
    if (navigation.drawerView === 'form') {
      onClose()
    } else if (navigation.drawerView === 'trust') {
      createSubmit.closeSetupTrust()
    } else if (isAddProjectView(navigation.drawerView) && addProject.flow.page) {
      addProject.flow.back(addProject.flow.page)
    } else {
      navigation.transitionDrawer('form')
    }
  }

  return (
    <BottomDrawerModalHost visible={visible} onRequestClose={requestClose}>
      <NewWorktreeFormSheet
        visible={navigation.formSheetVisible}
        interactive={navigation.formSheetInteractive}
        loading={repoCatalog.loading}
        hasRepos={repos.length > 0 || groupPick.options.length > 0}
        // A failed project read doesn't hide groups that can still be picked.
        loadError={groupPick.options.length > 0 ? null : repoCatalog.loadError}
        onRetryLoad={repoCatalog.retryLoad}
        addFlow={isAddProjectView(navigation.formContentView) ? addProject.flow : null}
        onAddProject={addProject.available ? (way) => addProject.open(way, 'form') : null}
        project={groupPick.pickedName ? { label: groupPick.pickedName } : selectedProject}
        runTarget={
          group ? groupRunTarget(group, t, hostPlatform, hostLabelById) : selectedRunTarget
        }
        repoSelection={selection}
        projectBadgeColor={selectedRepo ? getMobileWorkspaceRepoBadgeColor(selectedRepo) : null}
        selectedRepoIsGit={group ? false : selectedRepoIsGit}
        selectedRepoConnectionId={selectedRepoConnectionId}
        selectedRepoName={
          selectedRepo?.displayName ??
          t('components.newWorktreeModal.remoteRepository', 'Remote repository')
        }
        sshGate={executionTarget.sshGate}
        composer={composer}
        selectedAgent={agentSelection.selectedAgent}
        account={agentAccount}
        agentDetectionNotice={agentSelection.formNotice}
        showAdvanced={showOptions}
        note={note}
        setupCommand={setupScript.setupCommand}
        setupSource={setupScript.setupSource}
        setupRunPolicy={setupScript.setupRunPolicy}
        setupDecisionChoice={setupScript.setupDecisionChoice}
        runSetup={setupScript.runSetup}
        waitForSetup={setupScript.waitForSetup}
        error={error}
        creating={createSubmit.creating || groupCreate.creating}
        canCreate={canCreate}
        optionsAvailable={!group}
        onClose={onClose}
        onOpenExternalUrl={openExternalUrl}
        onOpenProject={() => openPicker('project')}
        onOpenRunTarget={group ? undefined : () => openPicker('runTarget')}
        onOpenSource={navigation.openSourceDrawer}
        onClearError={() => setError('')}
        onConnect={lockWith(() => void executionTarget.connect())}
        onOpenAgent={() => openPicker('agent')}
        onOpenAccount={() => openPicker('account')}
        onShowAdvancedChange={lockWith((show) => {
          if (!show) {
            setNoteOptions('folded')
          }
          setupScript.setShowAdvanced(show)
        })}
        onNoteChange={setNote}
        onSetupDecisionChange={lockWith(setupScript.setSetupDecisionChoice)}
        onRunSetupChange={lockWith(setupScript.setRunSetup)}
        onWaitForSetupChange={lockWith(setupScript.setWaitForSetup)}
        onCreate={lockWith(() => void (group ? groupCreate.create() : createSubmit.create()))}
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
        projectPickerItems={projectPickerItems}
        groupPickerItems={groupPick.options}
        selectedProjectId={groupPick.pickedName ? groupPick.selectedOptionId : selectedProjectId}
        runTargetPickerItems={runTargetPickerItems}
        agentPicker={agentSelection.picker}
        account={agentAccount}
        setupTrustPrompt={createSubmit.setupTrustPrompt}
        creating={createSubmit.creating}
        onSourceRepoChange={(repo) => selectRepo(repo, false)}
        onRepoChange={(repo) => selectRepo(repo, true)}
        onRunTargetChange={(repo) => {
          desktopDefaultHost.recordPickedRepo(repo)
          selectRepo(repo, true)
        }}
        onGroupChange={(picked) => {
          // A group's workspace takes a name only: a source picked for a repo would show but not be sent.
          composer.handleClearSmartNameSelection()
          groupPick.pick(picked)
        }}
        onAgentChange={lockWith(agentSelection.selectAgent)}
        onTransitionToForm={() => navigation.transitionDrawer('form')}
        onApproveSetupTrust={(alwaysTrust) => void createSubmit.approveSetupTrust(alwaysTrust)}
        onSkipSetupTrust={createSubmit.skipSetupTrust}
        onCloseSetupTrust={createSubmit.closeSetupTrust}
        onAddProject={addProject.available ? () => addProject.open('choose', 'project') : null}
      />
    </BottomDrawerModalHost>
  )
}
