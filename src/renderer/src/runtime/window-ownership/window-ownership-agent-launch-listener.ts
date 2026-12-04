import { translate } from '@/i18n/i18n'
import {
  isWorkspaceOwnedByThisWindow,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import {
  workspaceIdentityOf,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../../shared/window-ownership/window-claims'
import type {
  OwnershipAgentLaunchAck,
  OwnershipAgentLaunchRequest
} from '../../../../shared/window-ownership/window-ownership-contracts'
import {
  executeOwnerWindowAgentLaunch,
  type OwnerLaunchExecutionOutcome
} from './window-ownership-agent-launch-executors'
import { isWorkspaceReleasingInThisWindow } from './window-ownership-release-listener'

const MAX_HANDLED_LAUNCH_REQUESTS = 512

export type WindowOwnershipAgentLaunchHandlerDeps = {
  readonly isWorkspaceOwned: (workspace: WindowWorkspaceRef) => boolean
  readonly isWorkspaceReleasing: (identity: WorkspaceIdentity) => boolean
  readonly refreshOwnershipSnapshot: () => Promise<void>
  readonly ensureWorkspaceLoaded: (request: OwnershipAgentLaunchRequest) => Promise<boolean>
  readonly executeLaunch: (request: OwnershipAgentLaunchRequest) => OwnerLaunchExecutionOutcome
  readonly reply: (ack: OwnershipAgentLaunchAck) => void
  readonly maxHandledEntries?: number
}

export function createWindowOwnershipAgentLaunchHandler(
  deps: WindowOwnershipAgentLaunchHandlerDeps
): {
  handle(request: OwnershipAgentLaunchRequest): Promise<void>
} {
  const maxHandled = Math.max(1, deps.maxHandledEntries ?? MAX_HANDLED_LAUNCH_REQUESTS)
  const handledRequestIds = new Set<string>()
  const inFlightRequestIds = new Set<string>()

  const rememberHandled = (requestId: string): void => {
    handledRequestIds.delete(requestId)
    handledRequestIds.add(requestId)
    while (handledRequestIds.size > maxHandled) {
      const oldest = handledRequestIds.values().next().value
      if (oldest === undefined) {
        break
      }
      handledRequestIds.delete(oldest)
    }
  }

  return {
    async handle(request: OwnershipAgentLaunchRequest): Promise<void> {
      const { requestId, workspace } = request
      if (handledRequestIds.has(requestId) || inFlightRequestIds.has(requestId)) {
        deps.reply({ requestId, ok: true, alreadyHandled: true })
        return
      }

      const identity = workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)
      if (deps.isWorkspaceReleasing(identity)) {
        deps.reply({ requestId, ok: false, code: 'not_owner' })
        return
      }

      if (!deps.isWorkspaceOwned(workspace)) {
        await deps.refreshOwnershipSnapshot()
        if (deps.isWorkspaceReleasing(identity) || !deps.isWorkspaceOwned(workspace)) {
          deps.reply({ requestId, ok: false, code: 'not_owner' })
          return
        }
      }

      inFlightRequestIds.add(requestId)
      try {
        const loaded = await deps.ensureWorkspaceLoaded(request)
        if (deps.isWorkspaceReleasing(identity) || !deps.isWorkspaceOwned(workspace)) {
          deps.reply({ requestId, ok: false, code: 'not_owner' })
          return
        }
        if (!loaded) {
          deps.reply({
            requestId,
            ok: false,
            code: 'launch_failed',
            message: translate(
              'ownership.launchAgent.workspaceMissing',
              'Workspace was not found in the owner window.'
            )
          })
          return
        }
        if (handledRequestIds.has(requestId)) {
          deps.reply({ requestId, ok: true, alreadyHandled: true })
          return
        }
        rememberHandled(requestId)
        const outcome = deps.executeLaunch(request)
        if (outcome.ok) {
          deps.reply({ requestId, ok: true })
        } else {
          deps.reply({
            requestId,
            ok: false,
            code: 'launch_failed',
            message: outcome.message
          })
        }
      } catch (error) {
        deps.reply({
          requestId,
          ok: false,
          code: 'launch_failed',
          message: error instanceof Error ? error.message : 'Failed to start agent in owner window.'
        })
      } finally {
        inFlightRequestIds.delete(requestId)
      }
    }
  }
}

/** Receive main-routed cross-window agent launches for workspaces owned by this window. */
export function installWindowOwnershipAgentLaunchListener(unsubs: (() => void)[]): void {
  const ownership = typeof window !== 'undefined' ? window.api?.ownership : undefined
  if (!ownership?.onLaunchAgent || !ownership?.replyLaunchAgentResult) {
    return
  }
  const handler = createWindowOwnershipAgentLaunchHandler({
    isWorkspaceOwned: (workspace) =>
      isWorkspaceOwnedByThisWindow(workspace.workspaceKey, workspace.hostId),
    isWorkspaceReleasing: (identity) => isWorkspaceReleasingInThisWindow(identity),
    refreshOwnershipSnapshot: async () => {
      try {
        const snapshot = await ownership.get()
        setWindowOwnershipSnapshot(snapshot)
      } catch {
        // Keep current snapshot if refresh fails.
      }
    },
    ensureWorkspaceLoaded: async (request) => {
      const { workspaceKey, hostId } = request.workspace
      if (useAppStore.getState().getKnownWorktreeById(workspaceKey, hostId)) {
        return true
      }
      await useAppStore
        .getState()
        .fetchWorktrees(request.payload.repoId, { executionHostId: hostId })
      return Boolean(useAppStore.getState().getKnownWorktreeById(workspaceKey, hostId))
    },
    executeLaunch: executeOwnerWindowAgentLaunch,
    reply: (ack) => ownership.replyLaunchAgentResult(ack)
  })
  unsubs.push(
    ownership.onLaunchAgent((request) => {
      void handler.handle(request)
    })
  )
}
