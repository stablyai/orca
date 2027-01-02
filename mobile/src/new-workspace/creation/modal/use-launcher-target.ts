import { useCallback, useMemo, useEffect, useState, useLayoutEffect, useRef } from 'react'
import { getRepoSshConnectionId } from '#shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '#shared/execution-host/default-worktree-host'
import { getProjectIdentityKey } from '#shared/project/host-setup/project-host-setup-projection'
import { useDesktopDefaultWorktreeHost } from '../runtime/use-desktop-default-worktree-host'
import { shouldPreserveWorkspaceSourceOnRepoChange } from '#shared/new-workspace/workspace-source'
import { useNewWorktreeRuntimeCapabilities } from '../worktree-create-capability'
import { useHostDescriptor } from '../../../host-descriptors/host-descriptor-store'
import { isSameMobileWorkspaceRepo } from '../../../worktree/repositories/new-workspace-dialog-repo-selection'
import type { MobileWorkspaceRepo, NewWorktreeModalProps } from '../forms/new-worktree-modal-types'
import { useNewWorkspaceAgentSelection } from '../runtime/use-new-workspace-agent-selection'
import { useNewWorkspaceExecutionTarget } from '../runtime/use-new-workspace-execution-target'
import {
  draftCheckout,
  draftGroup,
  readDraftGroup,
  type DraftGroup
} from '../../launcher/launcher-draft-project'
import { useNewWorkspaceRepositories } from '../runtime/use-new-workspace-repositories'
import { useNewWorkspaceRuntimeContext } from '../runtime/use-new-workspace-runtime-context'
import { useNewWorkspaceSetupScript } from '../runtime/use-new-workspace-setup-script'
import type { useNewWorktreeDrawerNavigation } from './use-new-worktree-drawer-navigation'
import { useNewWorkspaceAddProject } from './use-new-workspace-add-project'
import { resolveFormHost } from './new-workspace-form-host'
import {
  type useModalLifecycle,
  useNewWorkspaceComposerState
} from './use-new-workspace-modal-state'
import { useLauncherFrame } from '../../launcher/launcher-frame'
import { useLauncherMenu } from '../../launcher/LauncherBox'
import { useLauncherDictation } from '../../launcher/launcher-dictation'
import { useLauncherRows } from '../../launcher/use-launcher-place'
import { useLauncher } from '../../launcher/use-launcher'
import { useClientState } from '../../../query/host-mutation'
import { useLauncherDraft } from '../../launcher/use-launcher-draft'
import { onLauncherProjectRestored } from '../../launcher/launcher-sent-drafts'
import { useRestoredSource } from '../../launcher/launcher-restored-source'
import type { ComposerSourceState } from '../../source-selection/use-composer-source-state'
import { MOBILE_PROJECTLESS_THREADS_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { isNoProject, NO_PROJECT_DRAFT } from '../thread-without-project'
import { readAgentChoice } from '../../launcher/launcher-last-choice'

export function useLauncherRepositories(props: NewWorktreeModalProps) {
  const { hostId, visible, client: desktopClient, serverClients, folderLaunch } = props
  const saved = useLauncherDraft(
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
  // What was picked last here goes before the desktop's own default.
  const runHost =
    normalizeDefaultWorktreeHostId(saved.runHost) ?? desktopDefaultHost.defaultWorktreeHostId
  const project = useLauncherFrame()?.project
  const initialProject = project?.initial ?? null
  const onConsumeInitial = project?.onConsumeInitial
  const [initialOverrideApplied, setInitialOverrideApplied] = useState(false)
  const onApplyInitialProject = useCallback(() => {
    setInitialOverrideApplied(true)
    onConsumeInitial?.()
  }, [onConsumeInitial])
  useEffect(
    () =>
      onLauncherProjectRestored((key) => {
        if (key === saved.task.key) {
          setInitialOverrideApplied(false)
          onConsumeInitial?.()
        }
      }),
    [onConsumeInitial, saved.task.key]
  )
  const suppressDraftProject = Boolean(initialProject || initialOverrideApplied)
  const [pickedGroup, setPickedGroup] = useState<DraftGroup | null | undefined>()
  const restoredSource = useRestoredSource(saved.task.key)
  const unassignedPrompt =
    saved.status === 'loaded' && !saved.project && !!saved.prompt.trim() && !restoredSource
  const unused = saved.knownEmpty && !restoredSource
  const draftProject =
    saved.status === 'loaded' && !unused && !suppressDraftProject ? saved.project : null
  const takesNoProject = props.hostCapabilities?.includes(
    MOBILE_PROJECTLESS_THREADS_RUNTIME_CAPABILITY
  )
  // A project brought from another computer comes before the last pick here.
  // Only once loaded: the draft may name a project of its own.
  const lastPick =
    saved.status === 'loaded' && saved.noProject && takesNoProject && !suppressDraftProject
      ? NO_PROJECT_DRAFT
      : ''
  const shownFirst = draftProject || project?.carried || lastPick
  const group =
    pickedGroup === undefined && !folderLaunch ? readDraftGroup(shownFirst) : (pickedGroup ?? null)
  // Replacing all the text in a restored draft must not switch back to the underlying repo.
  useLayoutEffect(() => {
    if (pickedGroup === undefined && group) {
      setPickedGroup(group)
    }
  }, [group, pickedGroup])
  const repoCatalog = useNewWorkspaceRepositories({
    client: desktopClient,
    serverClients,
    hostId,
    visible,
    preferLast:
      startsThreads && preferLast && (unused || unassignedPrompt) && !suppressDraftProject,
    defaultWorktreeHostId: runHost,
    movedProject: project?.carried,
    initialProject,
    onApplyInitialProject,
    draftProject: group ? null : draftProject,
    initialRepo: folderLaunch && {
      id: folderLaunch.repoId,
      executionHostId: folderLaunch.executionHostId
    }
  })
  const { selectedRepo } = repoCatalog
  const shown = group
    ? isNoProject(group)
      ? NO_PROJECT_DRAFT
      : null
    : selectedRepo
      ? getProjectIdentityKey(selectedRepo)
      : undefined
  // A project this computer lacks goes on to the next one, unless another was picked here.
  const carried = project?.carried
  const standIn = !!carried && (saved.status !== 'loaded' || saved.project === carried)
  const onShown = project?.onShown
  useEffect(() => {
    if (shown !== undefined && !standIn) {
      onShown?.(shown)
    }
  }, [onShown, shown, standIn])
  const { setProject, setPlace, shownPlace, setNoProject, setPrompt, setNote, setAttachments } =
    saved
  const checkout = group ? draftGroup(group) : selectedRepo && draftCheckout(selectedRepo)
  // An upload or dictation can finish after the user picks another project.
  const currentCheckout = useRef(checkout)
  const { lockAutoSelection } = repoCatalog
  useLayoutEffect(() => {
    currentCheckout.current = checkout
    if (checkout && unassignedPrompt && !saved.botChoice) {
      setProject(checkout)
      lockAutoSelection()
    }
  }, [checkout, unassignedPrompt, saved.botChoice, setProject, lockAutoSelection])
  const groupChoice = {
    picked: group,
    setPicked: (next: DraftGroup | null) => {
      if (initialProject) {
        onApplyInitialProject()
      }
      setPickedGroup(next)
      setNoProject(isNoProject(next) ? '1' : '')
      if (next) {
        setProject(draftGroup(next))
      }
    }
  }
  const edits = useMemo(() => {
    const bindCheckout =
      (save: typeof setPrompt): typeof setPrompt =>
      (text) => {
        if (currentCheckout.current) {
          setProject(currentCheckout.current)
          setPlace(shownPlace.current)
        }
        save(text)
      }
    return {
      setPrompt: bindCheckout(setPrompt),
      setNote: bindCheckout(setNote),
      setAttachments: bindCheckout(setAttachments)
    }
  }, [setProject, setPlace, shownPlace, setPrompt, setNote, setAttachments])
  const draft = {
    ...saved,
    ...edits,
    // A moved draft may still name a project shared by several checkouts.
    sendDraft: (withPrompt: boolean, withNote: boolean, source: ComposerSourceState | null) => {
      setNoProject(isNoProject(group) ? '1' : '')
      return saved.sendDraft(withPrompt, withNote, checkout ?? undefined, source)
    }
  }
  return {
    draft,
    editPrompt: (text: string) => {
      if (checkout) {
        lockAutoSelection()
      } else if (unused && saved.project && text.trim()) {
        // Keep the normal default selection without reviving a previous empty draft's project.
        setProject('')
        setPlace('')
      }
      edits.setPrompt(text)
    },
    groupChoice,
    restoredSource,
    startsThreads,
    desktopDefaultHost,
    runHost,
    repoCatalog,
    setPreferLast
  }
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

export function useLauncherTarget(
  props: NewWorktreeModalProps,
  repositories: ReturnType<typeof useLauncherRepositories>,
  navigation: ReturnType<typeof useNewWorktreeDrawerNavigation>,
  onStarted: ReturnType<typeof useModalLifecycle>['onStarted']
) {
  const {
    visible,
    client: desktopClient,
    serverClients,
    hostId,
    hostLabelById,
    existingWorktrees,
    folderLaunch
  } = props
  const { draft, startsThreads, desktopDefaultHost, repoCatalog, setPreferLast } = repositories
  const { selectedRepo, lockAutoSelection } = repoCatalog
  // A folder's form adds to that folder's repos only, so it offers no new project.
  const addProject = useNewWorkspaceAddProject({
    groupChoice: repositories.groupChoice,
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
    setPrompt: draft.setPrompt,
    lockAutoSelection,
    setError
  })
  const menus = useLauncherMenu()
  const runtime = useNewWorkspaceRuntimeContext(client, visible, hostId, repoServer, setPreferLast)
  desktopDefaultHost.observeDesktopRuntime(!repoServer, runtime)
  const execution = useFormExecution(props, formHost, repoCatalog, groupPick.pickedName !== null)
  const { repoRuntime, selectedRepoConnectionId, executionTarget } = execution
  const catalog = useLauncherRows({
    enabled: startsThreads && !group && groupPick.pickedName == null,
    desktopClient,
    hostId,
    hostCapabilities: props.hostCapabilities,
    repoServer,
    desktopRows: existingWorktrees,
    desktopLoading: props.existingWorktreesLoading === true,
    repo: selectedRepo
  })
  const { composer, hasManualSource, selectedRepoIsGit } = useNewWorkspaceComposerState({
    client,
    visible,
    selectedRepo,
    existingWorktrees: catalog.rows,
    group,
    folderLaunch,
    draftKey: draft.task.key,
    restoredSource: repositories.restoredSource,
    jiraIssueKeyCasing: runtime.runtimeSettings?.jiraIssueKeyCasing,
    lockAutoSelection,
    onError: setError
  })
  const agentSelection = useNewWorkspaceAgentSelection({
    visible,
    runtimeSettings: runtime.runtimeSettings,
    settingsPending: runtime.settingsPending && runtime.runtimeSettings === null,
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
    open: menus.menu ?? navigation.drawerView,
    hostSettings: runtime.runtimeSettings,
    draft,
    hasUploadTarget: groupPick.pickedName !== null ? !!group : !!selectedRepo,
    connectionId: selectedRepoConnectionId,
    setError,
    onStarted
  })
  function selectRepo(repo: MobileWorkspaceRepo, clearRepoScopedSource: boolean): void {
    groupPick.clear()
    launcher.bots.pick(null)
    const repoChanged = !selectedRepo || !isSameMobileWorkspaceRepo(repo, selectedRepo)
    repoCatalog.setSelectedRepo(repo)
    draft.setProject(draftCheckout(repo))
    if (
      clearRepoScopedSource &&
      repoChanged &&
      !shouldPreserveWorkspaceSourceOnRepoChange(composer.linkedWorkItem)
    ) {
      composer.handleClearSmartNameSelection()
    }
  }

  return {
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
  }
}
