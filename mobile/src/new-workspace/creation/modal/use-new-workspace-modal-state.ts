import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { getComposerRepoWorktreeBranches } from '../../../../../src/shared/new-workspace/composer-branch-selection'
import type { SmartModeAvailabilityInput } from '../../source-selection/mobile-smart-source-modes'
import { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { useWorktreeCreateBasePrefetch } from '../use-worktree-create-base-prefetch'
import type { useNewWorktreeRuntimeCapabilities } from '../worktree-create-capability'
import type { useDesktopDefaultWorktreeHost } from '../runtime/use-desktop-default-worktree-host'
import type { useNewWorkspaceRuntimeContext } from '../runtime/use-new-workspace-runtime-context'
import type { useNewWorkspaceSetupScript } from '../runtime/use-new-workspace-setup-script'
import type { MobileWorkspaceRepo, NewWorktreeModalProps } from '../forms/new-worktree-modal-types'
import { formHostRepos, type resolveFormHost } from './new-workspace-form-host'
import type { useNewWorkspaceAddProject } from './use-new-workspace-add-project'
import { useNewWorkspaceProjectChoices } from './use-new-workspace-project-choices'

export function useNewWorkspaceComposerState(args: {
  client: NewWorktreeModalProps['client']
  visible: boolean
  selectedRepo: MobileWorkspaceRepo | null
  existingWorktrees: NewWorktreeModalProps['existingWorktrees']
  group: unknown
  folderLaunch: NewWorktreeModalProps['folderLaunch']
  lockAutoSelection: () => void
  onError: (error: string) => void
}) {
  const { client, visible, selectedRepo, existingWorktrees, group, folderLaunch } = args
  const selectedRepoWorktreeBranches = useMemo(
    () => getComposerRepoWorktreeBranches(existingWorktrees ?? [], selectedRepo?.id ?? null),
    [existingWorktrees, selectedRepo]
  )
  const composer = useMobileComposerSource({
    client,
    selectedRepoId: selectedRepo?.id ?? null,
    worktreeBranches: selectedRepoWorktreeBranches,
    onError: args.onError
  })
  const hasManualSource = Boolean(group || composer.createSelection || composer.resolvingBase)
  useLayoutEffect(() => {
    if (hasManualSource) {
      args.lockAutoSelection()
    }
  }, [hasManualSource, args.lockAutoSelection])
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
  return { composer, hasManualSource, selectedRepoIsGit }
}

export function useNewWorkspaceAvailability(args: {
  repos: readonly MobileWorkspaceRepo[]
  repoServer: ReturnType<typeof resolveFormHost>['repoServer']
  selectedRepo: MobileWorkspaceRepo | null
  selectedRepoIsGit: boolean
  group: ReturnType<typeof useNewWorkspaceAddProject>['groupPick']['selected']
  groupMissingName: string | null
  preferredHostId: ReturnType<typeof useDesktopDefaultWorktreeHost>['preferredProjectHostId']
  hostPlatform: NodeJS.Platform | null
  hostLabelById: NewWorktreeModalProps['hostLabelById']
  runtime: ReturnType<typeof useNewWorkspaceRuntimeContext>
  repoRuntime: ReturnType<typeof useNewWorktreeRuntimeCapabilities>
  setupScript: ReturnType<typeof useNewWorkspaceSetupScript>
  agentCanCreate: boolean
  groupCreating: boolean
  createBusy: boolean
  sshBlocked: boolean
}) {
  const { selectedRepo, selectedRepoIsGit, group, runtime, repoRuntime, setupScript } = args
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
    () => formHostRepos(args.repos, args.repoServer),
    [args.repos, args.repoServer]
  )
  const choices = useNewWorkspaceProjectChoices({
    repos: args.repos,
    selectedRepo,
    group,
    preferredHostId: args.preferredHostId,
    hostPlatform: args.hostPlatform,
    hostLabelById: args.hostLabelById
  })
  const needsSetupChoice = Boolean(setupScript.setupCommand) && setupScript.setupRunPolicy === 'ask'
  const canCreate =
    args.agentCanCreate &&
    (group
      ? !args.groupCreating
      : selectedRepo != null &&
        !args.createBusy &&
        !args.sshBlocked &&
        !setupScript.pending &&
        (!needsSetupChoice || setupScript.setupDecisionChoice != null) &&
        !args.groupMissingName)
  return { sourceAvailability, hostRepos, pasteRepos, ...choices, needsSetupChoice, canCreate }
}

export function useModalLifecycle(props: NewWorktreeModalProps) {
  const dismissed = useRef(false)
  useLayoutEffect(() => {
    dismissed.current = false
    return () => {
      dismissed.current = true
    }
  }, [])
  function cancel() {
    if (!dismissed.current) {
      dismissed.current = true
      props.onClose('cancel')
    }
  }
  function onClose() {
    if (!dismissed.current) {
      props.onClose('started')
    }
  }
  const onCreated: NewWorktreeModalProps['onCreated'] = (...args) => {
    // The folder owns its pending submission even after its form closes.
    if (!dismissed.current || props.folderLaunch) {
      dismissed.current = true
      props.onCreated(...args)
    }
  }
  const onStarted: NonNullable<NewWorktreeModalProps['onThreadStarted']> = (...args) => {
    if (!dismissed.current) {
      onClose()
      dismissed.current = true
      props.onThreadStarted?.(...args)
    }
  }
  return { cancel, onClose, onCreated, onStarted }
}
