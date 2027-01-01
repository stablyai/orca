import { desktopParentOrigin } from '../../../workspaces/creation/local/local-create-lineage'
import { appendLineageDiagnosticComment } from '../../../runtime/workspaces/lineage/runtime-worktree-lineage-recording'
import { rootOnlyFolderLineage } from '../../../runtime/workspaces/lineage/folder-create-lineage'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { getLocalWorktreeCatalogVersion } from '../../../workspaces/catalog/local-worktree-scan-generation'
import type {
  CreateWorktreeArgs,
  CreateWorktreeResult,
  AdoptProvisionedRootArgs,
  RunApprovedWorktreeSetupArgs,
  RunApprovedWorktreeSetupResult,
  RunSetupBeforeChatArgs
} from '../../../../shared/worktree/create-types'
import type { RuntimeWindowPart } from '../../../runtime/window-ownership/runtime-window-part'
import type { WorkspaceCreationsPart } from '../../../runtime/workspaces/creation/workspace-creations-part'
import type { WorkspaceLookupsPart } from '../../../runtime/workspaces/catalog/workspace-lookups-part'
import { runApprovedCreatedWorktreeSetup } from '../../../runtime/workspaces/creation/created-worktree-approved-setup'
import { runCreatedWorktreeSetupBeforeChat } from '../../../runtime/workspaces/creation/created-worktree-chat-setup'
import {
  addWorktreeCreatePhaseAttributes,
  withWorktreeSpan
} from '../../../observability/instrumentation'
import { workspaceSourceSchema } from '../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { WorkspaceSource } from '../../../../shared/workspace/creation/workspace-source'

import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { createLocalWorktree } from '../../../workspaces/creation/local/create-local-worktree'
import { notifyWorktreesChanged } from '../../../workspaces/catalog/worktree-change-notifications'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { track } from '../../../telemetry/client'
import { classifyWorkspaceCreateError } from '../../../workspaces/creation/workspace-create-error-classifier'
import { getCohortAtEmit } from '../../../telemetry/cohort-classifier'
import { adoptProvisionedRootSshCheckout } from '../../../workspaces/catalog/provisioned-root-ssh-adoption'
import { normalizeLinkedWorkItemFields } from '../ipc-context-schemas'
import { createFolderWorkspace } from '../../../workspaces/creation/folder-workspace-creation'
import {
  findExactRepoOwner,
  isCapturedRepoCurrent
} from '../../../workspaces/catalog/worktree-host-ownership'
import { requireWorktreeCreateRoute } from '../../../workspaces/creation/worktree-create-execution-host-route'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { workspaceLifecycleKey } from '../../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { beginWorkspaceCreateTelemetry } from '../../../workspaces/creation/workspace-create-telemetry'
import { assertWslMoveRepoWritable } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { assertWorkspaceCreateNotInOfflineWsl } from '../../../wsl/host-lifecycle/wsl-offline-project-admission'
import { applyWorkspaceCreatePluginHook } from '../../../plugins/hooks/workspace-create-plugin-hook'
import { withProjectWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
import { createdWorktreeLifecycleIdentity } from '../../../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import { OWNERSHIP_CREATED_ELSEWHERE_CHANNEL } from '../../../../shared/window-ownership/window-ownership-contracts'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../../shared/window-ownership/window-claims'

type WorktreeCreateHost = {
  resolveSenderWindow(sender: Electron.WebContents): { windowKey: string; kind: string } | null
  ownerOf(workspace: WorkspaceIdentity): string
  sendToSenderWindow(sender: Electron.WebContents, channel: string, payload: unknown): void
  getUserDataPath(): string
}

export async function finalizeCreatedWorktreeOwnership(
  runtime: {
    parts: {
      catalog: Pick<WorkspaceLookupsPart, 'resolveWorkspaceIdentity'>
      window: Pick<RuntimeWindowPart, 'windowOwnership'>
    }
  },
  workspaceCreation: Pick<WorkspaceCreationsPart, 'noteWorkspaceCreated'>,
  host: Pick<WorktreeCreateHost, 'resolveSenderWindow' | 'ownerOf' | 'sendToSenderWindow'>,
  sender: Electron.WebContents,
  repoId: string,
  worktree: CreateWorktreeResult['worktree'],
  hostId: ReturnType<typeof getRepoExecutionHostId>
): Promise<string> {
  await workspaceCreation.noteWorkspaceCreated(
    worktree.hostId === hostId ? worktree : { ...worktree, hostId }
  )
  runtime.parts.window.windowOwnership.reconcileNewProjectWorkspacesIfDirty()
  const createdWorkspace = runtime.parts.catalog.resolveWorkspaceIdentity(worktree.id, hostId)
  const senderWindow = host.resolveSenderWindow(sender)
  const creatorWindowKey = senderWindow?.windowKey ?? MAIN_WINDOW_KEY
  const isSecondarySidebar = senderWindow?.kind === 'workspace' || senderWindow?.kind === 'bot'
  if (isSecondarySidebar && host.ownerOf(createdWorkspace) !== creatorWindowKey) {
    try {
      await runtime.parts.window.windowOwnership.claim(
        {
          kind: 'workspace',
          hostId,
          workspaceKey: worktree.id,
          ...(worktree.instanceId ? { instanceId: worktree.instanceId } : {})
        },
        { windowKey: creatorWindowKey },
        // Creator launch flow selects the workspace and opens its startup surface.
        { cause: 'user', select: false }
      )
    } catch (error) {
      // Worktree already exists on disk; fall through to ownerOf so create still succeeds without duplicating on retry.
      console.warn('[worktrees:create] Failed to claim created worktree in sender window:', {
        repoId,
        worktreeId: worktree.id,
        creatorWindowKey,
        error
      })
    }
  }
  const ownerWindowKey = host.ownerOf(createdWorkspace)
  if (creatorWindowKey !== ownerWindowKey) {
    host.sendToSenderWindow(sender, OWNERSHIP_CREATED_ELSEWHERE_CHANNEL, {
      workspace: createdWorkspace,
      windowKey: ownerWindowKey
    })
  }
  return ownerWindowKey
}

export function registerWorktreeCreateHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar,
  host: WorktreeCreateHost
): void {
  const { mainWindow, store, runtime, options } = context

  ipc.handle(
    'worktrees:create',
    async (event, rawArgs: CreateWorktreeArgs): Promise<CreateWorktreeResult> => {
      const args = normalizeLinkedWorkItemFields(rawArgs)
      // Parent Git spans without recording user branch names or remote URLs.
      return withWorktreeSpan({ stage: 'create' }, async (span) => {
        const repo = store.getRepo(args.repoId)
        if (!repo) {
          throw new Error(`Repo not found: ${args.repoId}`)
        }
        assertWslMoveRepoWritable(store, repo)
        assertWorkspaceCreateNotInOfflineWsl(repo, store.getSettings())
        return withProjectWorktreeCreate(repo, async () => {
          const createArgs = await applyWorkspaceCreatePluginHook(args, repo)

          let result: CreateWorktreeResult
          // Keep failure telemetry in the handler so rejected creates retain their stage.
          const telemetry = beginWorkspaceCreateTelemetry({
            source: args.telemetrySource,
            entryPoint: 'app',
            repoPath: repo.path,
            fromExistingBranch: typeof args.baseBranch === 'string' && args.baseBranch.length > 0,
            isFolder: isFolderRepo(repo)
          })
          const creation = runtime.parts.workspaces.workspaceLifecycle?.openCreate({
            creationId: args.creationId,
            repoId: repo.id,
            keyOf: (worktreeId) => workspaceLifecycleKey(getRepoExecutionHostId(repo), worktreeId)
          })
          try {
            // Track operational failures; malformed IPC rejected above is outside the creation funnel.
            if (isFolderRepo(repo)) {
              // Folder creation registers metadata; its setup prep checks ownership itself.
              if (store.getSettings().workspaceLineagePolicy === 'same-project') {
                const resolution = rootOnlyFolderLineage(
                  await runtime.parts.projects.resolveLineageForWorktreeCreate(
                    {
                      parentWorkspace: createArgs.parentWorkspace,
                      ...desktopParentOrigin(createArgs),
                      crossStoreParent: createArgs.crossStoreParent,
                      comment: createArgs.comment
                    },
                    repo
                  )
                )
                result = await createFolderWorkspace(
                  {
                    ...createArgs,
                    comment: appendLineageDiagnosticComment(createArgs.comment, resolution)
                  },
                  repo,
                  store
                )
                if (resolution.kind === 'none' && resolution.warnings.length) {
                  result.warnings = resolution.warnings
                }
              } else {
                result = await createFolderWorkspace(createArgs, repo, store)
              }
            } else {
              // Resolve executionHostId-only SSH ownership before any local Git operation.
              const createRoute = requireWorktreeCreateRoute(repo)
              if (createRoute.kind === 'ssh') {
                // Record ownership before refusal so failure telemetry retains its host.
                telemetry.timing.recordExecutionHost('ssh')
                throw new SshHostNotServedError(createRoute.connectionId)
              }
              result = await createLocalWorktree(
                createArgs,
                repo,
                store,
                mainWindow,
                runtime,
                telemetry.timing,
                creation?.named
              )
            }
          } catch (error) {
            telemetry.failed(error)
            throw error
          } finally {
            creation?.close()
          }
          if (result.timing) {
            addWorktreeCreatePhaseAttributes(span, result.timing)
          }

          telemetry.succeeded(result.timing, result.worktree)

          if (isFolderRepo(repo)) {
            notifyWorktreesChanged(mainWindow, repo.id)
          }

          options?.onWorktreeLifecycle?.({
            kind: 'created',
            worktreeId: result.worktree.id,
            path: result.worktree.path,
            branch: result.worktree.branch,
            ...createdWorktreeLifecycleIdentity(result.worktree)
          })

          // Register the fresh row and flush placement before reading ownerOf.
          const createdHostId = result.worktree.hostId ?? getRepoExecutionHostId(repo)
          const ownerWindowKey = await finalizeCreatedWorktreeOwnership(
            runtime,
            runtime.parts.workspaceCreation,
            host,
            event.sender,
            repo.id,
            result.worktree,
            createdHostId
          )

          // Stamp after the create notification bumps generation so the reply names its resulting catalog.
          return {
            ...result,
            catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
            ownerWindowKey
          }
        })
      })
    }
  )

  ipc.handle(
    'worktrees:runApprovedSetup',
    (_event, args: RunApprovedWorktreeSetupArgs): Promise<RunApprovedWorktreeSetupResult> =>
      // A click on the trust prompt is the user's act, so it may start the repo's WSL distro.
      runApprovedCreatedWorktreeSetup(
        runtime,
        runtime.parts.workspaceCreation,
        `id:${args.worktreeId}`,
        args.approvedSetupHash,
        { wslUserAct: true }
      )
  )

  ipc.handle('worktrees:runSetupBeforeChat', (_event, args: RunSetupBeforeChatArgs) =>
    runCreatedWorktreeSetupBeforeChat(runtime.parts.workspaceCreation, args)
  )

  ipc.handle(
    'worktrees:adoptProvisionedRoot',
    async (event, rawArgs: AdoptProvisionedRootArgs): Promise<CreateWorktreeResult> => {
      const args = normalizeLinkedWorkItemFields(rawArgs)
      return withWorktreeSpan({ stage: 'create' }, async () => {
        const repo = findExactRepoOwner(store, args.repoId, args.executionHostId)
        if (!repo || isFolderRepo(repo)) {
          throw new Error('Provisioned-root repository ownership is missing or ambiguous.')
        }
        assertWslMoveRepoWritable(store, repo)
        const sourceParse = workspaceSourceSchema.safeParse(args.telemetrySource)
        const source: WorkspaceSource = sourceParse.success ? sourceParse.data : 'unknown'
        let result: CreateWorktreeResult
        try {
          result = await adoptProvisionedRootSshCheckout({
            userDataPath: host.getUserDataPath(),
            request: args,
            repo,
            store,
            isRepoCurrent: () => isCapturedRepoCurrent(store, repo, args.executionHostId)
          })
        } catch (error) {
          track('workspace_create_failed', {
            source,
            error_class: classifyWorkspaceCreateError(error),
            ...getCohortAtEmit()
          })
          throw error
        }
        track('workspace_created', {
          source,
          from_existing_branch: false,
          ...getCohortAtEmit()
        })
        notifyWorktreesChanged(mainWindow, repo.id)
        options?.onWorktreeLifecycle?.({
          kind: 'created',
          worktreeId: result.worktree.id,
          path: result.worktree.path,
          branch: result.worktree.branch,
          ...createdWorktreeLifecycleIdentity(result.worktree)
        })
        const adoptedHostId = result.worktree.hostId ?? getRepoExecutionHostId(repo)
        const ownerWindowKey = await finalizeCreatedWorktreeOwnership(
          runtime,
          runtime.parts.workspaceCreation,
          host,
          event.sender,
          repo.id,
          result.worktree,
          adoptedHostId
        )
        return {
          ...result,
          catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
          ownerWindowKey
        }
      })
    }
  )
}
