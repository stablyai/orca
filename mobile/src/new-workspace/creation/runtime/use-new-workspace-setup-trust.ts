import { useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import type { CreatedWorkspaceWarning } from '../../../host-new-worktree-session-route'
import type { OrcaHookTrustRepoRef } from '../../../../../src/shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { PersistedTrustedOrcaHooks } from '../../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import type { SetupDecision } from '../../../../../src/shared/worktree/create-types'
import type { OrcaHookTrustPrompt } from '../../../components/hook-trust/OrcaHookTrustDrawer'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isSameMobileWorkspaceRepo } from '../../../worktree/repositories/new-workspace-dialog-repo-selection'
import type { MobileComposerCreateSelection } from '../../source-selection/mobile-composer-source-types'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import type { NewWorktreeDrawerView } from '../modal/use-new-worktree-drawer-navigation'
import { projectUnavailableOnHostMessage } from './new-workspace-create-copy'
import { createdSetupRunFailed, runReviewedCreatedSetup } from '../created-worktree-setup-review'
import {
  approvedCreateSetup,
  persistSetupHookTrustApproval,
  type CreateSetupApproval
} from '../setup-hook-trust'

export type CreateOptions = {
  setupOverride?: Exclude<SetupDecision, 'inherit'>
  setupApproval?: CreateSetupApproval
  /** The source whose setup the user saw, so the create doesn't resolve it again. */
  selection?: MobileComposerCreateSelection
}

type CreatedWorkspace = { worktreeId: string; name: string; warning?: string }

export type SheetSetupTrustPrompt = OrcaHookTrustPrompt & {
  selection?: MobileComposerCreateSelection
  /** The workspace exists; only its skipped setup is under review. */
  created?: CreatedWorkspace
}

export function useNewWorkspaceSetupTrust(args: {
  client: RpcClient | null
  selectedRepo: MobileWorkspaceRepo | null
  repos: readonly OrcaHookTrustRepoRef[]
  trustedOrcaHooks: PersistedTrustedOrcaHooks
  setTrustedOrcaHooks: (trust: PersistedTrustedOrcaHooks) => void
  transitionDrawer: (view: Exclude<NewWorktreeDrawerView, 'transition'>) => void
  setError: Dispatch<SetStateAction<string>>
  createInFlight: () => boolean
  setCreating: (creating: boolean) => void
  create: (options: CreateOptions) => Promise<void>
  finishCreated: (created: CreatedWorkspace, notice?: CreatedWorkspaceWarning) => void
}) {
  const inFlightRef = useRef(false)
  const [pending, setPending] = useState<{
    prompt: SheetSetupTrustPrompt
    repo: MobileWorkspaceRepo | null
    stillConnected: (client: RpcClient | null) => boolean
    create: typeof args.create
    finishCreated: typeof args.finishCreated
  } | null>(null)
  const client =
    pending?.repo && args.selectedRepo && isSameMobileWorkspaceRepo(pending.repo, args.selectedRepo)
      ? args.client
      : null

  function ask(next: SheetSetupTrustPrompt): void {
    // The form can switch back to the desktop client while the server's review is open.
    // Trust is for this submission, even if discovery changes the default agent behind the sheet.
    const original = args.client
    const generation = original?.getGeneration?.()
    const connectedAt = original?.getLastConnectedAt()
    setPending({
      prompt: next,
      repo: args.selectedRepo,
      stillConnected: (current) =>
        current === original &&
        current?.getState() === 'connected' &&
        current.getGeneration?.() === generation &&
        current.getLastConnectedAt() === connectedAt,
      create: args.create,
      finishCreated: args.finishCreated
    })
    args.transitionDrawer('trust')
  }

  async function approve(alwaysTrust: boolean): Promise<void> {
    if (!pending || inFlightRef.current || args.createInFlight()) {
      return
    }
    const { prompt, finishCreated } = pending
    if (!client || !pending.stillConnected(client)) {
      if (prompt.created) {
        close(createdSetupRunFailed())
      } else {
        close()
        args.setError(projectUnavailableOnHostMessage())
      }
      return
    }
    inFlightRef.current = true
    args.setCreating(true)
    try {
      const nextTrust = await persistSetupHookTrustApproval({
        client,
        trust: args.trustedOrcaHooks,
        repos: args.repos,
        repoId: prompt.repoId,
        contentHash: prompt.contentHash,
        alwaysTrust: alwaysTrust && !prompt.versionOnly,
        saveVersion: alwaysTrust && prompt.versionOnly
      })
      setPending(null)
      if (!pending.stillConnected(client)) {
        if (prompt.created) {
          finishCreated(prompt.created, createdSetupRunFailed())
        } else {
          args.transitionDrawer('form')
          args.setError(
            translate(
              'sourceControl.reviewErrors.connectionChanged',
              'The Orca server connection changed. Try again.'
            )
          )
        }
        return
      }
      args.setTrustedOrcaHooks(nextTrust)
      if (prompt.created) {
        const notice = await runReviewedCreatedSetup(
          client,
          prompt.created.worktreeId,
          prompt.contentHash
        )
        finishCreated(prompt.created, notice)
        return
      }
      args.transitionDrawer('form')
      await pending.create({
        setupOverride: 'run',
        setupApproval: approvedCreateSetup(args.repos, prompt, alwaysTrust && !prompt.versionOnly),
        selection: prompt.selection
      })
    } catch (error) {
      if (prompt.created) {
        // The workspace exists; open it saying its setup didn't start.
        setPending(null)
        finishCreated(prompt.created, createdSetupRunFailed())
        return
      }
      args.setError(
        error instanceof Error
          ? error.message
          : translate('tasks.workspaceTrustDrawers.trustFailed', 'Failed to trust setup script.')
      )
    } finally {
      inFlightRef.current = false
      if (!args.createInFlight()) {
        args.setCreating(false)
      }
    }
  }

  // A workspace that already exists must open on the host that created it.
  function close(notice?: CreatedWorkspaceWarning): SheetSetupTrustPrompt | null {
    if (!pending || inFlightRef.current || args.createInFlight()) {
      return null
    }
    const { prompt, finishCreated } = pending
    setPending(null)
    if (prompt.created) {
      finishCreated(prompt.created, notice)
    } else {
      args.transitionDrawer('form')
    }
    return prompt
  }

  function skip(): void {
    const closed = close()
    if (!closed || closed.created) {
      return
    }
    if (client && pending?.stillConnected(client)) {
      void pending.create({ setupOverride: 'skip', selection: closed.selection })
    } else {
      args.setError(projectUnavailableOnHostMessage())
    }
  }

  return { prompt: pending?.prompt ?? null, ask, approve, close: () => void close(), skip }
}
