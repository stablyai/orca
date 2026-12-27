import { workerReviewTabId } from '#shared/window-ownership/window-ownership-agent-launch'
import { trySelectRevealedTab } from './window-ownership-tab-reveal'
import { receiveReviewOpen } from '@/lib/workspace/ownership/review-bot-open'
import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import { launchSessionForkInWindow } from '@/components/terminal-pane/session-fork/terminal-agent-session-fork-launch'
import { translate } from '@/i18n/i18n'
import { startFixChecksAgent } from '@/lib/source-control/checks/fix-checks-agent-launch'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { openRunChat } from '@/components/automations/runs/automation-run-workspace-action'
import { resumeAiVaultSessionInNewChat } from '@/lib/agent-session/resume/history/ai-vault-session-resume-in-chat-launch'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { launchWorkItemDirectFromCrossWindowPayload } from '@/lib/workspace/creation/work-item/launch-work-item-direct-cross-window'
import { launchCreatedWorktreeFromCrossWindowPayload } from '@/lib/workspace/creation/worktree-creation-flow-launch'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  workspaceIdentityOf,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../../shared/window-ownership/window-claims'
import type {
  OwnershipAgentLaunchAck,
  OwnershipAgentLaunchRequest
} from '../../../../shared/window-ownership/window-ownership-contracts'
import { isWorkspaceReleasingInThisWindow } from '@/runtime/window-ownership/releasing-workspaces'

export type OwnerLaunchExecutionOutcome = {
  readonly ok: boolean
  readonly message?: string
}

const MAX_HANDLED_LAUNCH_REQUESTS = 512

export type WindowOwnershipAgentLaunchHandlerDeps = {
  readonly isWorkspaceOwned: (workspace: WindowWorkspaceRef, tabId?: string) => boolean
  readonly isWorkspaceReleasing: (identity: WorkspaceIdentity) => boolean
  readonly refreshOwnershipSnapshot: () => Promise<void>
  readonly ensureWorkspaceLoaded: (request: OwnershipAgentLaunchRequest) => Promise<boolean>
  readonly executeLaunch: (
    request: OwnershipAgentLaunchRequest
  ) => Promise<OwnerLaunchExecutionOutcome> | OwnerLaunchExecutionOutcome
  readonly reply: (ack: OwnershipAgentLaunchAck) => void
  readonly maxHandledEntries?: number
}

async function executeOwnerWindowAgentLaunch(
  request: OwnershipAgentLaunchRequest
): Promise<OwnerLaunchExecutionOutcome> {
  const { workspaceKey: worktreeId, hostId } = request.workspace
  switch (request.payload.kind) {
    case 'foreground': {
      const payload = request.payload
      if (payload.action === 'fix-checks') {
        return {
          ok: await startFixChecksAgent({
            worktreeId,
            ownerHostId: hostId,
            requestId: request.requestId,
            repoId: payload.repoId,
            basePrompt: payload.basePrompt,
            launchSource: 'task_page'
          })
        }
      }
      if (payload.action === 'view-worker') {
        const session = {
          structuredSession: { workspaceId: worktreeId, sessionId: payload.sessionId }
        }
        const target = { kind: 'local' } as const
        const open = () => activateAiVaultStructuredSession(session, undefined, target)
        const tabId = workerReviewTabId(request)
        if (tabId) {
          let showFailure = false
          const outcome = await receiveReviewOpen(request.requestId, async (signal) => {
            if (!isTabOwnedByThisWindow(worktreeId, tabId, hostId)) {
              return false
            }
            if (!isWorkspaceOwnedByThisWindow(worktreeId, hostId)) {
              // Never schedule a deferred tab selection after the review has ended.
              return trySelectRevealedTab(worktreeId, tabId)
            }
            showFailure = true
            return activateAiVaultStructuredSession(
              session,
              {
                deps: sessionOpenDeps(signal),
                retry: open,
                onSuperseded: () => {
                  showFailure = false
                }
              },
              target
            )
          })
          // The sender hears whether the chat opened. Main also reveals a live owner's error card.
          return { ok: outcome === 'opened' || (outcome === 'failed' && showFailure) }
        }
        void open()
        return { ok: true }
      }
      if (payload.action === 'resume') {
        void resumeAiVaultSessionInNewChat(
          { executionHostId: hostId, sessionId: payload.sessionId, prepared: true },
          payload.agent,
          worktreeId,
          request.requestId
        )
      } else {
        const options = {
          executionHostId: hostId,
          runtimeEnvironmentId: payload.environmentId,
          providesInitialSurface: true
        }
        void openRunChat(worktreeId, payload.sessionId, payload.environmentId, (id) =>
          Boolean(activateAndRevealWorkspace(id, options))
        )
      }
      return { ok: true }
    }
    case 'work-item-direct':
      return launchWorkItemDirectFromCrossWindowPayload(
        request.requestId,
        worktreeId,
        hostId,
        request.payload
      )
    case 'session-fork': {
      const { accepted } = launchSessionForkInWindow({
        requestId: request.requestId,
        worktreeId,
        executionHostId: hostId,
        agent: request.payload.agent,
        prompt: request.payload.prompt,
        launchPlatform: request.payload.launchPlatform,
        activate: false
      })
      return accepted ? { ok: true } : { ok: false }
    }
    case 'worktree-creation-prepare':
      return { ok: true }
    case 'worktree-creation':
      return await launchCreatedWorktreeFromCrossWindowPayload(worktreeId, hostId, request.payload)
  }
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

      const tabId = workerReviewTabId(request)
      const ownsTarget = () => deps.isWorkspaceOwned(workspace, tabId)
      if (!ownsTarget()) {
        await deps.refreshOwnershipSnapshot()
        if (deps.isWorkspaceReleasing(identity) || !ownsTarget()) {
          deps.reply({ requestId, ok: false, code: 'not_owner' })
          return
        }
      }

      inFlightRequestIds.add(requestId)
      try {
        const loaded = await deps.ensureWorkspaceLoaded(request)
        if (deps.isWorkspaceReleasing(identity) || !ownsTarget()) {
          deps.reply({ requestId, ok: false, code: 'not_owner' })
          return
        }
        const { payload } = request
        // The chat opener says why a worker's workspace is gone.
        if (!loaded && !(payload.kind === 'foreground' && payload.action === 'view-worker')) {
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
        const outcome = await deps.executeLaunch(request)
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

type OwnerWindowLaunchBridge = Pick<
  NonNullable<Window['api']['ownership']>,
  'get' | 'replyLaunchAgentResult'
>

/** The handler for main-routed cross-window agent launches into workspaces this window owns. */
export function createOwnerWindowAgentLaunchHandler(
  ownership: OwnerWindowLaunchBridge
): ReturnType<typeof createWindowOwnershipAgentLaunchHandler> {
  return createWindowOwnershipAgentLaunchHandler({
    isWorkspaceOwned: (workspace, tabId) =>
      tabId
        ? isTabOwnedByThisWindow(workspace.workspaceKey, tabId, workspace.hostId)
        : isWorkspaceOwnedByThisWindow(workspace.workspaceKey, workspace.hostId),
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
      const loaded = () => {
        const row = useAppStore.getState().getKnownWorktreeById(workspaceKey, hostId)
        return row !== undefined && !row.unverified
      }
      if (loaded()) {
        return true
      }
      if (request.payload.kind === 'foreground') {
        if (useAppStore.getState().startupWorktreeRefreshCompleted) {
          return false
        }
        // Layout delivery can start before the catalog arrives. Leave time for the launch itself.
        return new Promise<boolean>((resolve) => {
          const finish = () => {
            clearTimeout(timeout)
            unsubscribe()
            resolve(loaded())
          }
          const timeout = setTimeout(finish, 10_000)
          const unsubscribe = subscribeAppStoreKeys(
            ['worktreesByRepo', 'folderWorkspaces', 'startupWorktreeRefreshCompleted'],
            () => {
              if (useAppStore.getState().startupWorktreeRefreshCompleted || loaded()) {
                finish()
              }
            }
          )
        })
      }
      await useAppStore
        .getState()
        .fetchWorktrees(request.payload.repoId, { executionHostId: hostId })
      return loaded()
    },
    executeLaunch: executeOwnerWindowAgentLaunch,
    reply: (ack) => ownership.replyLaunchAgentResult(ack)
  })
}
