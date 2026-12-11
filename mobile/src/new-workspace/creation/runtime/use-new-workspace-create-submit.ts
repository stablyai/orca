import { translate } from '../../../i18n/mobile-i18n'
import { settingsRead } from '../../../settings/mobile-settings-read-operations'
import { createdWorkspaceWarning } from '../../../host-new-worktree-session-route'
import { useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { PersistedTrustedOrcaHooks } from '../../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import type { RetiredNameRegistry } from '../../../../../src/shared/worktree/naming/retired-name-registry'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { folderCreateBusyMessage, uncertainCreateMessage } from './new-workspace-create-copy'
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
import { createdSetupReviewPrompt } from '../created-worktree-setup-review'
import { saveStartupPolicy } from './setup-agent-startup-policy-save'
import { useNewWorkspaceSetupTrust, type CreateOptions } from './use-new-workspace-setup-trust'
import { normalizeWorkspaceAgent } from '../workspace-agent-selection'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../../src/shared/worktree/create-types'
import type { AgentLaunchSupport } from '../../../session/agent-launch/agent-launch-request'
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
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import type { NewWorktreeDrawerView } from '../modal/use-new-worktree-drawer-navigation'
import { suggestCreatureNameForPaths as getSuggestedCreatureName } from '../../../../../src/shared/worktree/naming/worktree-name-suggestion'

type Composer = ReturnType<typeof useMobileComposerSource>

export function useNewWorkspaceCreateSubmit(args: {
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
  /** Opened from a folder: creates on that folder's host, attached to it, owned by the folder screen. */
  folderLaunch?: NewWorktreeFolderSubmit & {
    executionHostId: ExecutionHostId
    parent: WorktreeCreateParent
  }
}) {
  const createInFlightRef = useRef(false)
  const [creating, setCreating] = useState(false)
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
    if (!client || !selectedRepo || createInFlightRef.current) {
      return
    }
    createInFlightRef.current = true
    setCreating(true)
    args.setError('')
    const folder = args.folderLaunch
    // Admitted for the repo actually picked, before anything is sent; the folder screen owns it until it settles.
    const sameHost = folder && getRepoExecutionHostId(selectedRepo) === folder.executionHostId
    const admission = !folder ? undefined : sameHost ? folder.begin(selectedRepo) : null
    const presenting = (): boolean => folder?.presenting() ?? true
    const notify = (fn: () => void): void => (presenting() ? fn() : undefined)
    let outcome: Parameters<NewWorktreeFolderSubmission['settle']>[0] = 'cancelled'
    try {
      if (admission === null) {
        args.setError(folderCreateBusyMessage())
        return
      }
      if (args.sshGate.requiresConnection) {
        args.setError(
          translate(
            'newWorkspace.errors.connectBeforeCreate',
            'Connect {{repo}} before creating a workspace.',
            { repo: selectedRepo.displayName }
          )
        )
        return
      }
      let latestRuntimeSettings = args.runtimeSettings
      try {
        const settings = settingsRead.interpret(await settingsRead.request(client))
        if (settings.accepted) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
          latestRuntimeSettings = settings.value as NewWorktreeRuntimeSettings
          args.setRuntimeSettings(latestRuntimeSettings)
        }
      } catch {
        // The runtime validates the same setting before spawning.
      }
      const agentId = args.selectedAgent.id
      if (
        agentId !== '__blank__' &&
        !isMobileTuiAgentEnabled(agentId, latestRuntimeSettings?.disabledTuiAgents)
      ) {
        args.setSelectedAgent(
          pickPreferredNewWorktreeAgent(latestRuntimeSettings, args.detectedAgentIds)
        )
        args.setAgentOverridden(false)
        args.setError(
          translate(
            'newWorkspace.errors.selectedAgentDisabled',
            'Selected agent is disabled. Choose an enabled agent before creating.'
          )
        )
        return
      }
      const trimmedName = args.composer.name.trim()
      const repoId = selectedRepo.id
      // Resolve a PR/MR start point once, so the create checks out the source whose setup was shown.
      const selection =
        options.selection ??
        (args.composer.createSelection &&
          (await resolveComposerSelectionBase(client, args.composer.createSelection, repoId)))
      const createRepoId = composerCreateRepoId(selection, repoId)
      // Setup is checked and shown for the repo the create lands in, which a work item may not share.
      const setupRepo =
        createRepoId === repoId ? selectedRepo : args.repos.find((r) => r.id === createRepoId)
      if (!setupRepo) {
        args.setError(
          translate(
            'newWorkspace.errors.projectUnavailableOnHost',
            "This item's project isn't available on this host."
          )
        )
        return
      }
      const setupDecision: WorkspaceCreateSetupDecision | null =
        options.setupOverride ??
        (!args.setupCommand
          ? 'inherit'
          : args.setupRunPolicy === 'ask'
            ? args.setupDecisionChoice
            : args.runSetup
              ? 'run'
              : 'skip')
      if (!setupDecision) {
        args.setError(
          translate(
            'newWorkspace.errors.chooseSetupScript',
            'Choose whether to run the setup script.'
          )
        )
        return
      }
      let setupApproval = options.setupApproval
      // The checkout may lack setup the created branch has, so check whenever setup isn't skipped.
      if (
        !setupApproval &&
        createSetupNeedsTrustCheck({
          sameRepo: setupRepo.id === selectedRepo.id,
          decision: setupDecision,
          runPolicy: args.setupRunPolicy
        })
      ) {
        const resolved = await resolveCreateSetupApproval({
          client,
          trust: args.trustedOrcaHooks,
          repos: args.repos,
          repo: setupRepo,
          createSource: selection ? composerSetupHooksCreateSource(selection) : { kind: 'base' }
        })
        if ('ask' in resolved) {
          setupTrust.ask({ ...resolved.ask, ...(selection ? { selection } : {}) })
          return
        }
        setupApproval = resolved.approved
      }
      if (!(await saveStartupPolicy(client, setupRepo, args.setupWait, args.setError))) {
        return
      }
      const trimmedNote = args.note.trim() || undefined
      const shared = {
        client,
        setupDecision,
        approvedSetupHash: setupApproval?.approvedSetupHash,
        worktreeCreateIdempotency: args.getWorktreeCreateCutoverSupport(),
        agentLaunchSupported: args.getAgentLaunchSupport(),
        parent: folder?.parent
      }
      const result = selection
        ? await createWorkspaceFromComposerSource({
            ...shared,
            hostId: args.hostId,
            selection,
            targetRepoId: selectedRepo.id,
            agent: { choice: normalizeWorkspaceAgent(agentId) ?? 'blank' },
            workspaceName: trimmedName || undefined,
            note: trimmedNote,
            nameIsAutoManaged: args.composer.isNameAutoManaged,
            branchIntentSupported: args.getBranchIntentSupport(
              selection.kind === 'branch' && selection.reuse ? 'open-existing-v2' : 'create-new'
            )
          })
        : await createBlankWorkspace({
            ...shared,
            repoId,
            baseName:
              trimmedName ||
              getSuggestedCreatureName(
                args.existingWorktreePaths ?? [],
                undefined,
                args.retiredWorktreeNames
              ),
            nameWasGenerated: !trimmedName,
            createdWithAgentId: agentId !== '__blank__' ? agentId : undefined,
            comment: trimmedNote
          })
      if ('error' in result) {
        // Refused on a resend after a lost reply: the first send may have created it.
        outcome = result.replayed ? 'uncertain' : 'failed'
        if (outcome === 'failed') {
          notify(triggerError)
        }
        args.setError(
          outcome === 'uncertain' ? uncertainCreateMessage(folder !== undefined) : result.error
        )
        return
      }
      outcome = 'created'
      notify(triggerSuccess)
      const { setupTrustMismatch: mismatch, ...created } = result
      if (mismatch) {
        // The host skipped setup because the created branch's differs from what was approved.
        const { repos, trustedOrcaHooks: trust } = args
        const prompt = createdSetupReviewPrompt({ repo: setupRepo, repos, trust, mismatch })
        setupTrust.ask({ ...prompt, created })
        return
      }
      args.onClose()
      args.onCreated(created.worktreeId, created.name, createdWorkspaceWarning(created.warning))
    } catch (error) {
      // A lost reply may still have created it.
      outcome = isRpcDeliveryUnknown(error) ? 'uncertain' : 'failed'
      if (folder && outcome === 'uncertain') {
        // The folder screen refreshes and holds it until its list shows it; sending again could create a second one.
        args.setError(uncertainCreateMessage(true))
      } else {
        notify(triggerError)
        args.setError(
          error instanceof Error
            ? error.message
            : translate('tasks.worktreeCreateRetry.createFailed', 'Failed to create workspace')
        )
      }
    } finally {
      admission?.settle(outcome)
      createInFlightRef.current = false
      setCreating(false)
    }
  }

  return {
    creating,
    setupTrustPrompt: setupTrust.prompt,
    create,
    approveSetupTrust: setupTrust.approve,
    closeSetupTrust: setupTrust.close,
    skipSetupTrust: setupTrust.skip
  }
}
