import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { getComposerRepoWorktreeBranches } from '../../../../../src/shared/new-workspace/composer-branch-selection'
import type { SmartModeAvailabilityInput } from '../../source-selection/mobile-smart-source-modes'
import type { ComposerSourceState } from '../../source-selection/use-composer-source-state'
import { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import { useWorktreeCreateBasePrefetch } from '../use-worktree-create-base-prefetch'
import type { useNewWorktreeRuntimeCapabilities } from '../worktree-create-capability'
import type { useNewWorkspaceRuntimeContext } from '../runtime/use-new-workspace-runtime-context'
import type { useNewWorkspaceSetupScript } from '../runtime/use-new-workspace-setup-script'
import { useLauncherFrame } from '../../launcher/launcher-frame'
import type { useLauncherDraft } from '../../launcher/use-launcher-draft'
import { closeLauncherSource, holdLauncherSource } from '../../launcher/launcher-restored-source'
import type { LauncherSend } from '../../launcher/launcher-sent-drafts'
import {
  dismissFailedSends,
  draftResult,
  trackSentWorkspace,
  type SentPlace,
  type WorkspaceSend,
  type WorkspaceSendResult
} from '../../sent/sent-workspaces'
import type { JiraIssueKeyCasing } from '../../../../../src/shared/ui-chrome/ui-chrome-types'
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
  draftKey: string
  /** From a create that failed after its launcher closed. */
  restoredSource: ComposerSourceState | null
  jiraIssueKeyCasing: JiraIssueKeyCasing | undefined
  lockAutoSelection: () => void
  onError: (error: string) => void
}) {
  const { client, visible, selectedRepo, existingWorktrees, group, folderLaunch } = args
  const selectedRepoWorktreeBranches = useMemo(
    () => getComposerRepoWorktreeBranches(existingWorktrees ?? [], selectedRepo?.id ?? null),
    [existingWorktrees, selectedRepo]
  )
  const source = useLauncherFrame()?.source
  const composer = useMobileComposerSource({
    initial: source?.carried,
    client,
    selectedRepoId: selectedRepo?.id ?? null,
    worktreeBranches: selectedRepoWorktreeBranches,
    jiraIssueKeyCasing: args.jiraIssueKeyCasing,
    onError: args.onError
  })
  const { movable } = composer
  const onShown = source?.onShown
  useEffect(() => onShown?.(movable), [movable, onShown])
  const { draftKey, restoredSource } = args
  const { isEmpty } = composer
  useLayoutEffect(() => (isEmpty ? undefined : holdLauncherSource(draftKey)), [draftKey, isEmpty])
  const restore = useRef(composer.restore)
  useLayoutEffect(() => {
    restore.current = composer.restore
  })
  useLayoutEffect(() => {
    if (restoredSource) {
      restore.current(restoredSource)
    }
  }, [restoredSource])
  const hasManualSource = Boolean(group || composer.createSelection || composer.resolvingBase)
  const hasProject = Boolean(group || selectedRepo)
  useLayoutEffect(() => {
    // One brought from another computer comes before the project does.
    if (hasManualSource && hasProject) {
      args.lockAutoSelection()
    }
  }, [hasManualSource, hasProject, args.lockAutoSelection])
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
  preferredHostId: ExecutionHostId | null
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

export function useModalLifecycle(
  props: NewWorktreeModalProps,
  draft: Pick<ReturnType<typeof useLauncherDraft>, 'clearNotice' | 'prompt' | 'task'> & {
    sendDraft: (
      withPrompt: boolean,
      withNote: boolean,
      source: ComposerSourceState | null
    ) => LauncherSend | undefined
  }
) {
  const computer = useLauncherFrame()?.machine?.label
  const cardHost = props.folderLaunch ? undefined : props.hostId
  const dismissed = useRef(false)
  useLayoutEffect(() => {
    dismissed.current = false
    if (cardHost) {
      dismissFailedSends(cardHost)
    }
    return () => {
      dismissed.current = true
    }
  }, [cardHost])
  function leave() {
    if (!dismissed.current) {
      dismissed.current = true
      closeLauncherSource(draft.task.key)
      props.onClose('cancel')
    }
  }
  function onClose() {
    if (!dismissed.current) {
      closeLauncherSource(draft.task.key)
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
  function cancel() {
    // Seen now, so it isn't said again.
    draft.clearNotice()
    if (cardHost) {
      dismissFailedSends(cardHost)
    }
    leave()
  }
  // Closes at once: a tray shows the workspace being made, and the draft keeps its text until then.
  const send = props.closesOnSend
    ? (
        withPrompt: boolean,
        source: ComposerSourceState | null,
        place: SentPlace,
        withNote = true
      ): WorkspaceSend => {
        // A folder's form starts with the folder's own name.
        const kept = props.folderLaunch ? null : source
        const sentDraft = draft.sendDraft(withPrompt, withNote, kept)
        // A folder's screen shows its own creates.
        const sent =
          props.folderLaunch || !props.hostId
            ? {
                finish: async (result: WorkspaceSendResult) =>
                  sentDraft?.finish(draftResult(result))
              }
            : trackSentWorkspace(
                props.hostId,
                {
                  ...place,
                  computer: place.computer ?? computer,
                  task: withPrompt ? draft.prompt : ''
                },
                sentDraft
              )
        leave()
        return sent
      }
    : undefined
  const onStarted: NonNullable<NewWorktreeModalProps['onThreadStarted']> = (...args) => {
    if (!dismissed.current) {
      onClose()
      dismissed.current = true
      props.onThreadStarted?.(...args)
    }
  }
  return { cancel, send, onClose, onCreated, onStarted }
}
