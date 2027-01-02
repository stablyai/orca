import type { RepoChoices } from '../workspace-create-params'
import { routeExecutionHostOf } from '../../../worktree/row-presentation/host-list-highlight'
import { settingsRead } from '../../../settings/mobile-settings-read-operations'
import { createdWorkspaceWarning } from '../../../host-new-worktree-session-route'
import { useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { PersistedTrustedOrcaHooks } from '../../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import type { RetiredNameRegistry } from '../../../../../src/shared/worktree/naming/retired-name-registry'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import * as createCopy from './new-workspace-create-copy'
import { triggerError, triggerSuccess } from '../../../platform/haptics/haptics'
import type { WorktreeCreateParent } from '../worktree-create-retry'
import { createBlankWorkspace } from '../blank-workspace-create'
import { isMobileTuiAgentEnabled } from '../../../agents/mobile-tui-agents'
import { createSetupNeedsTrustCheck, resolveCreateSetupApproval } from '../setup-hook-trust'
import {
  composerSetupHooksCreateSource,
  createWorkspaceFromComposerSource,
  resolveComposerSelectionBase,
  composerCreateRepoId
} from '../source-workspace-create'
import type { WorkspaceSend } from '../../sent/sent-workspaces'
import { keepUnsentPrompt } from '../unsent-prompt'
import { createdSetupReviewPrompt } from '../created-worktree-setup-review'
import { saveStartupPolicy } from './setup-agent-startup-policy-save'
import {
  useNewWorkspaceSetupTrust,
  type CreateOptions,
  type SheetSetupTrustPrompt
} from './use-new-workspace-setup-trust'
import { normalizeWorkspaceAgent } from '../workspace-agent-selection'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../../src/shared/worktree/create-types'
import type { AgentLaunchSupport } from '../../../session/agent-launch/agent-launch-request'
import { phoneNativeChatDefault } from '../../../session/agent-launch/phone-native-chat-default'
import type { WorkspaceSshGate } from '../workspace-ssh-gate'
import type { useMobileComposerSource } from '../../source-selection/use-mobile-composer-source'
import type { WorktreeCreateIdempotencySupport } from '../worktree-create-idempotency-policy'
import {
  pickPreferredNewWorktreeAgent,
  type NewWorktreeAgentOption,
  type NewWorktreeRuntimeSettings
} from './new-worktree-agent-selection'
import type {
  MobileWorkspaceRepo,
  NewWorktreeFolderSubmission,
  NewWorktreeFolderSubmit,
  NewWorktreeModalProps,
  SetupRunPolicy
} from '../forms/new-worktree-modal-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import { sessionWorktreeRecordRead } from '../../../worktree/catalog/session-worktree-record-operations'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import {
  isStartIdSpent,
  releaseLauncherStartId,
  reserveLauncherStartId,
  stopAwaitingLauncherStart,
  type LauncherStartId
} from '../../launcher/launcher-start-id'
import type { NewWorktreeDrawerView } from '../modal/use-new-worktree-drawer-navigation'
import { suggestCreatureNameForPaths as getSuggestedCreatureName } from '../../../../../src/shared/worktree/naming/worktree-name-suggestion'

type Composer = ReturnType<typeof useMobileComposerSource>

/** Null while the project asks and nobody has answered. */
function chosenSetupDecision(
  args: {
    setupCommand: string | null
    setupRunPolicy: SetupRunPolicy
    setupDecisionChoice: Exclude<WorkspaceCreateSetupDecision, 'inherit'> | null
    runSetup: boolean
  },
  override: WorkspaceCreateSetupDecision | undefined
): WorkspaceCreateSetupDecision | null {
  if (override) {
    return override
  }
  if (!args.setupCommand) {
    return 'inherit'
  }
  if (args.setupRunPolicy === 'ask') {
    return args.setupDecisionChoice
  }
  return args.runSetup ? 'run' : 'skip'
}

async function isWorkspaceDeleted(client: RpcClient, worktreeId: string): Promise<boolean> {
  try {
    const response = await sessionWorktreeRecordRead.request(client, {
      worktree: `id:${worktreeId}`
    })
    return !response.ok && response.error.code === 'selector_not_found'
  } catch {
    return false
  }
}

/** Tells the card, and returns what it warns of. */
async function finishSent(
  sent: WorkspaceSend,
  created: { worktreeId: string; name: string; warning?: string },
  setupChanged: boolean,
  promptKept: boolean,
  spentStartId: string | undefined
): Promise<string> {
  const said = [created.warning, setupChanged && createCopy.setupChangedMessage()]
    .filter(Boolean)
    .join(' ')
  const { worktreeId, name } = created
  await sent.finish({
    created: { worktreeId, name, warning: said || undefined },
    spentStartId,
    restore: promptKept ? 'prompt' : undefined
  })
  return said
}

export function useNewWorkspaceCreateSubmit(args: {
  repoChoices?: RepoChoices
  client: RpcClient | null
  hostId?: string
  repos: readonly MobileWorkspaceRepo[]
  selectedRepo: MobileWorkspaceRepo | null
  selectedAgent: NewWorktreeAgentOption
  setSelectedAgent: (agent: NewWorktreeAgentOption) => void
  setAgentOverridden: (overridden: boolean) => void
  runtimeSettings: NewWorktreeRuntimeSettings | null
  setRuntimeSettings: (settings: NewWorktreeRuntimeSettings) => void
  detectedAgentIds: Set<string> | null
  sshGate: WorkspaceSshGate
  composer: Composer
  note: string
  /** The task box's text, sent as the agent's first message. */
  prompt?: string
  /** Model and effort picked with the agent. */
  sessionOptions?: Readonly<Record<string, string>>
  settleDraft: (promptSent: boolean, noteSent: boolean) => Promise<string | undefined>
  draftKey: string
  existingWorktreePaths?: readonly string[]
  retiredWorktreeNames: RetiredNameRegistry
  setupCommand: string | null
  setupRunPolicy: SetupRunPolicy
  setupDecisionChoice: Exclude<WorkspaceCreateSetupDecision, 'inherit'> | null
  runSetup: boolean
  setupWait: boolean | null
  trustedOrcaHooks: PersistedTrustedOrcaHooks
  setTrustedOrcaHooks: (trust: PersistedTrustedOrcaHooks) => void
  getWorktreeCreateCutoverSupport: () => Promise<WorktreeCreateIdempotencySupport | false>
  getAgentLaunchSupport: () => Promise<AgentLaunchSupport | false>
  getBranchIntentSupport: (intent: 'open-existing-v2' | 'create-new') => Promise<boolean>
  transitionDrawer: (view: Exclude<NewWorktreeDrawerView, 'transition'>) => void
  setError: Dispatch<SetStateAction<string>>
  onCreated: NewWorktreeModalProps['onCreated']
  onClose: () => void
  /** Closes the form while the create runs on, holding its text until the create answers. */
  send?: (withPrompt: boolean, project: string) => WorkspaceSend
  /** Opened from a folder: creates on that folder's host, attached to it, owned by the folder screen. */
  folderLaunch?: NewWorktreeFolderSubmit & {
    executionHostId: ExecutionHostId
    parent: WorktreeCreateParent
  }
}): {
  creating: boolean
  /** Still reading what it needs: nothing was sent yet, so it can be left. */
  preparing: boolean
  /** The form closes on a create that hasn't been sent: a tray follows it from here. False where there is none, so nothing is made. */
  leave: () => boolean
  setupTrustPrompt: SheetSetupTrustPrompt | null
  create: () => Promise<void>
  approveSetupTrust: (alwaysTrust: boolean) => Promise<void>
  closeSetupTrust: () => void
  skipSetupTrust: () => void
} {
  const createInFlightRef = useRef(false)
  const [creating, setCreating] = useState(false)
  const [requested, setRequested] = useState(false)
  const abandoned = useRef(false)
  // Once the form has closed on its create, how that ends is told there.
  const sent = useRef<WorkspaceSend | null>(null)
  const handOver = useRef<(() => WorkspaceSend | null) | null>(null)
  const setupTrust = useNewWorkspaceSetupTrust({
    ...args,
    createInFlight: () => createInFlightRef.current,
    setCreating,
    create: (options) => create(options),
    finishCreated: ({ worktreeId, name, warning }, notice) => {
      args.onClose()
      args.onCreated(worktreeId, name, createdWorkspaceWarning(warning, notice))
    }
  })

  async function create(options: CreateOptions = {}): Promise<void> {
    const { client, selectedRepo } = args
    if (!client || !selectedRepo || createInFlightRef.current || sent.current) {
      return
    }
    createInFlightRef.current = true
    setCreating(true)
    args.setError('')
    const folder = args.folderLaunch
    // Admitted for the repo actually picked, before anything is sent; the folder screen owns it until it settles.
    const admission = folder
      ? getRepoExecutionHostId(selectedRepo) === folder.executionHostId
        ? folder.begin(selectedRepo)
        : null
      : undefined
    const presenting = (): boolean => folder?.presenting() ?? true
    let outcome: Parameters<NewWorktreeFolderSubmission['settle']>[0] = 'cancelled'
    let createRequested = false
    let project = selectedRepo.displayName
    const createdWithAgentId =
      args.selectedAgent.id !== '__blank__' ? args.selectedAgent.id : undefined
    const prompt = createdWithAgentId ? args.prompt?.trim() || undefined : undefined
    handOver.current = () => (sent.current ??= args.send?.(!!prompt, project) ?? null)
    let startId: LauncherStartId | null = null
    let spentStartId: string | undefined
    // The task went out under this id, or never did; it is kept only while nobody knows what became of it.
    const startEnded = async (launchSent: boolean, uncertain: boolean): Promise<void> => {
      if (!startId) {
        return
      }
      stopAwaitingLauncherStart(startId.id)
      if (isStartIdSpent(startId, launchSent, uncertain)) {
        spentStartId = startId.id
        if (!sent.current) {
          await releaseLauncherStartId(args.draftKey, startId.id)
        }
      }
    }
    const refuse = async (message: string, uncertain = false): Promise<void> => {
      if (sent.current) {
        await sent.current.finish({ failed: message, uncertain, spentStartId })
      } else {
        args.setError(message)
      }
    }
    const showCreateError = async (uncertain: boolean, message: string): Promise<void> => {
      outcome = uncertain ? 'uncertain' : 'failed'
      // Uncertain is not a failure to retry: creating again could make a second one.
      const said = uncertain ? createCopy.uncertainCreateMessage(folder !== undefined) : message
      if (!sent.current && !uncertain && presenting()) {
        triggerError()
      }
      await refuse(said, uncertain)
    }
    try {
      if (admission === null) {
        args.setError(createCopy.folderCreateBusyMessage())
        return
      }
      if (args.sshGate.requiresConnection) {
        args.setError(createCopy.connectBeforeCreateMessage(selectedRepo.displayName))
        return
      }
      let latestRuntimeSettings = args.runtimeSettings
      try {
        const settingsReply = await settingsRead.request(client)
        const settings = settingsRead.interpret(settingsReply)
        if (settings.accepted) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
          latestRuntimeSettings = settings.value as NewWorktreeRuntimeSettings
          args.setRuntimeSettings(latestRuntimeSettings)
        }
      } catch {
        // The runtime validates the same setting before spawning.
      }
      if (
        args.selectedAgent.id !== '__blank__' &&
        !isMobileTuiAgentEnabled(args.selectedAgent.id, latestRuntimeSettings?.disabledTuiAgents)
      ) {
        args.setSelectedAgent(
          pickPreferredNewWorktreeAgent(latestRuntimeSettings, args.detectedAgentIds)
        )
        args.setAgentOverridden(false)
        await refuse(createCopy.selectedAgentDisabledMessage())
        return
      }

      const trimmedName = args.composer.name.trim()
      const baseName =
        trimmedName ||
        getSuggestedCreatureName(
          args.existingWorktreePaths ?? [],
          undefined,
          args.retiredWorktreeNames
        )
      const composed = args.composer.createSelection
      // Resolve a PR/MR start point once, so the create checks out the source whose setup was shown.
      const selection =
        options.selection ??
        (composed && (await resolveComposerSelectionBase(client, composed, selectedRepo.id)))
      const createRepoId = composerCreateRepoId(selection, selectedRepo.id)
      // Setup is checked and shown for the repo the create lands in, which a work item may not share.
      const setupRepo =
        createRepoId === selectedRepo.id
          ? selectedRepo
          : args.repos.find(
              (repo) =>
                repo.id === createRepoId &&
                routeExecutionHostOf(getRepoExecutionHostId(repo)) ===
                  routeExecutionHostOf(getRepoExecutionHostId(selectedRepo))
            )
      if (!setupRepo) {
        await refuse(createCopy.projectUnavailableOnHostMessage())
        return
      }
      project = setupRepo.displayName
      const setupDecision = chosenSetupDecision(args, options.setupOverride)
      if (!setupDecision) {
        await refuse(createCopy.chooseSetupScriptMessage())
        return
      }
      let setupApproval = options.setupApproval
      // The checkout may lack setup the created branch has, so check whenever setup isn't skipped.
      const needsTrustCheck = createSetupNeedsTrustCheck({
        sameRepo: setupRepo.id === selectedRepo.id,
        decision: setupDecision,
        runPolicy: args.setupRunPolicy
      })
      if (needsTrustCheck && !setupApproval) {
        const resolved = await resolveCreateSetupApproval({
          client,
          trust: args.trustedOrcaHooks,
          repos: args.repos,
          repo: setupRepo,
          createSource: selection ? composerSetupHooksCreateSource(selection) : { kind: 'base' }
        })
        if ('ask' in resolved) {
          if (sent.current) {
            // Nobody is there to review it: the next Start asks.
            await refuse(createCopy.chooseSetupScriptMessage())
          } else {
            setupTrust.ask({ ...resolved.ask, ...(selection ? { selection } : {}) })
          }
          return
        }
        setupApproval = resolved.approved
      }
      if (!(await saveStartupPolicy(client, setupRepo, args.setupWait, refuse))) {
        return
      }
      const common = {
        client,
        prompt,
        sessionOptions: args.sessionOptions,
        nativeChatDefault: await phoneNativeChatDefault(latestRuntimeSettings),
        setupDecision,
        approvedSetupHash: setupApproval?.approvedSetupHash,
        worktreeCreateIdempotency: args.getWorktreeCreateCutoverSupport(),
        agentLaunchSupported: args.getAgentLaunchSupport(),
        repoChoices: createRepoId === selectedRepo.id ? args.repoChoices : undefined,
        parent: folder?.parent
      }
      const reserveStart = async () =>
        prompt
          ? await reserveLauncherStartId(
              args.draftKey,
              JSON.stringify([
                args.hostId,
                getRepoExecutionHostId(setupRepo),
                createRepoId,
                createdWithAgentId,
                args.sessionOptions,
                trimmedName,
                args.note.trim(),
                setupDecision,
                selection,
                common.repoChoices,
                folder?.parent
              ]),
              prompt,
              baseName
            )
          : null
      startId = await reserveStart()
      if (abandoned.current) {
        return
      }
      createRequested = true
      setRequested(true)
      await handOver.current()?.ask()
      const make = () =>
        selection
          ? createWorkspaceFromComposerSource({
              ...common,
              hostId: args.hostId,
              selection,
              startId: startId?.id,
              targetRepo: setupRepo,
              agent: { choice: normalizeWorkspaceAgent(args.selectedAgent.id) ?? 'blank' },
              workspaceName: trimmedName || undefined,
              note: args.note.trim() || undefined,
              nameIsAutoManaged: args.composer.isNameAutoManaged,
              jiraIssueKeyCasing: latestRuntimeSettings?.jiraIssueKeyCasing,
              branchIntentSupported: args.getBranchIntentSupport(
                selection.kind === 'branch' && selection.reuse ? 'open-existing-v2' : 'create-new'
              )
            })
          : createBlankWorkspace({
              ...common,
              repoId: selectedRepo.id,
              baseName: startId?.name ?? baseName,
              startId: startId?.id,
              nameWasGenerated: !trimmedName,
              createdWithAgentId,
              comment: args.note.trim() || undefined
            })
      let result = await make()
      if (
        startId?.again &&
        'worktreeId' in result &&
        (await isWorkspaceDeleted(client, result.worktreeId))
      ) {
        // The first start made it and somebody deleted it since, so this one is a new task.
        stopAwaitingLauncherStart(startId.id)
        await releaseLauncherStartId(args.draftKey, startId.id)
        startId = await reserveStart()
        result = await make()
      }
      if ('error' in result) {
        // Refused on a resend after a lost reply: the first send may have created it.
        const uncertain = result.replayed === true || result.outcomeUnknown === true
        await startEnded(true, uncertain)
        await showCreateError(uncertain, result.error)
        return
      }
      outcome = 'created'
      await startEnded(true, false)
      if (presenting() && (!sent.current || folder)) {
        triggerSuccess()
      }
      const { setupTrustMismatch: mismatch, promptNotSent, promptUnconfirmed, ...made } = result
      const kept = promptNotSent
        ? await keepUnsentPrompt(args.hostId, made, prompt && promptNotSent)
        : { started: made, handedOver: !promptUnconfirmed }
      const created = kept.started
      if (sent.current) {
        const said = await finishSent(
          sent.current,
          created,
          !!mismatch,
          !!prompt && !kept.handedOver,
          spentStartId
        )
        args.onCreated(created.worktreeId, created.name, createdWorkspaceWarning(said))
        return
      }
      const draftWarning = await args.settleDraft(kept.handedOver && !!prompt, true)
      if (draftWarning) {
        created.warning = [created.warning, draftWarning].filter(Boolean).join(' ')
      }
      if (mismatch) {
        // The host skipped setup because the created branch's differs from what was approved.
        setupTrust.ask({
          ...createdSetupReviewPrompt({
            repo: setupRepo,
            repos: args.repos,
            trust: args.trustedOrcaHooks,
            mismatch
          }),
          created
        })
        return
      }
      args.onClose()
      args.onCreated(created.worktreeId, created.name, createdWorkspaceWarning(created.warning))
    } catch (error) {
      // A lost create reply may still have created it; an earlier read's can't have.
      const uncertain = createRequested && isRpcDeliveryUnknown(error)
      // No answer at all, also the second time: the next Start keeps the id and asks again.
      if (!uncertain) {
        await startEnded(false, false)
      }
      await showCreateError(uncertain, createCopy.createWorkspaceErrorMessage(error))
    } finally {
      if (startId) {
        stopAwaitingLauncherStart(startId.id)
      }
      admission?.settle(outcome)
      createInFlightRef.current = false
      setCreating(false)
      setRequested(false)
    }
  }

  return {
    creating,
    preparing: creating && !requested,
    leave: () => {
      if (createInFlightRef.current) {
        handOver.current?.()
      }
      abandoned.current = !sent.current
      return !abandoned.current
    },
    setupTrustPrompt: setupTrust.prompt,
    create,
    approveSetupTrust: setupTrust.approve,
    closeSetupTrust: setupTrust.close,
    skipSetupTrust: setupTrust.skip
  }
}
