import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { DetectedWorktreeListResult } from '../../../../shared/worktree/types'
import type {
  HostQualifiedDetectedWorktreeResult,
  DirectSshDetectedWorktreeRequest,
  ProviderRequestId
} from '../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import {
  parseExecutionHostId,
  getRepoDialableSshTargetId
} from '../../../../shared/execution-host/execution-host'
import {
  registerSshProviderRequestAbort,
  getSshProviderAuthority,
  isCurrentSshProviderAuthority
} from '../../../ssh/connection/authority/ssh-provider-authority'
import type { DetectedWorktreeRequestArgs } from '../ipc-context-schemas'
import {
  hasValidDirectSshAuthority,
  listDetectedWorktreesForCapturedRepo
} from './detected-provider-listing'
import { listHostQualifiedDetectedWorktrees } from './host-qualified-worktree-listing'
import {
  findExactRepoOwner,
  isCapturedRepoCurrent
} from '../../../workspaces/catalog/worktree-host-ownership'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { withAbsenceReasons } from '../../../workspaces/removal/listing-absence-reasons'
import { dropWorkspacesTheListingInvalidates } from '../../../persistence/restoring-sessions/invalid-workspace-layout-purge'
import { notifyWatchedWorktreeCatalogChanged } from '../../../workspaces/catalog/watched-worktree-catalog-notification'
import { setWslStoppedWorktreeRescanNotifier } from './wsl-stopped-worktree-listing'
import { scanWorktreesStartingWslDistro } from './wsl-distro-starting-scan'
import { settleLocalDetectedListingWithin } from './settle-local-detected-listing'

export const DETECTED_WORKTREE_PROVIDER_TIMEOUT_MS = 30_000

function warnLocalListingUnsettled(repoId: string): void {
  console.warn(
    `[worktrees] local listDetected for ${repoId} did not settle in ${DETECTED_WORKTREE_PROVIDER_TIMEOUT_MS} ms; continuing with the metadata fallback (#43572)`
  )
}

export function registerDetectedWorktreeHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  const { store, detectedWorktreeCancellations } = context
  setWslStoppedWorktreeRescanNotifier((repoId) =>
    notifyWatchedWorktreeCatalogChanged(context.mainWindow, repoId)
  )

  ipc.handle(
    'worktrees:listDetected',
    async (
      event,
      args: DetectedWorktreeRequestArgs
    ): Promise<DetectedWorktreeListResult | HostQualifiedDetectedWorktreeResult> => {
      if ('executionHostId' in args) {
        const parsedHost = parseExecutionHostId(args.executionHostId)
        const directSshRequest = parsedHost?.kind === 'ssh'
        const controller = directSshRequest
          ? detectedWorktreeCancellations.begin(event, args.providerRequestId)
          : null
        const directArgs = args as DirectSshDetectedWorktreeRequest
        const removeAuthorityAbort =
          controller &&
          parsedHost?.kind === 'ssh' &&
          hasValidDirectSshAuthority(directArgs) &&
          directArgs.expectedAuthority.targetId === parsedHost.targetId
            ? registerSshProviderRequestAbort(directArgs.expectedAuthority, controller)
            : undefined
        let timedOut = false
        let removeAbortListener: (() => void) | undefined
        const abortedResult = controller
          ? new Promise<HostQualifiedDetectedWorktreeResult>((resolve) => {
              const onAbort = (): void => {
                resolve({
                  providerRequestId: args.providerRequestId,
                  executionHostId: args.executionHostId,
                  status: timedOut ? 'timed-out' : 'canceled'
                })
              }
              controller.signal.addEventListener('abort', onAbort, {
                once: true
              })
              removeAbortListener = () => controller.signal.removeEventListener('abort', onAbort)
            })
          : undefined
        const timeout = controller
          ? setTimeout(() => {
              timedOut = true
              controller.abort()
            }, DETECTED_WORKTREE_PROVIDER_TIMEOUT_MS)
          : undefined
        try {
          const providerResult = listHostQualifiedDetectedWorktrees(
            store,
            args,
            controller
              ? {
                  signal: controller.signal,
                  status: () => (timedOut ? 'timed-out' : 'canceled')
                }
              : undefined
          )
          if (abortedResult) {
            return await Promise.race([providerResult, abortedResult])
          }
          // A local host-qualified listing needs the same deadline as the legacy local path.
          return (
            (await settleLocalDetectedListingWithin(
              providerResult,
              DETECTED_WORKTREE_PROVIDER_TIMEOUT_MS,
              () => warnLocalListingUnsettled(args.repoId)
            )) ?? {
              providerRequestId: args.providerRequestId,
              executionHostId: args.executionHostId,
              status: 'timed-out'
            }
          )
        } finally {
          if (timeout) {
            clearTimeout(timeout)
          }
          removeAbortListener?.()
          removeAuthorityAbort?.()
          detectedWorktreeCancellations.finish(event, args.providerRequestId, controller)
        }
      }
      const repo = findExactRepoOwner(store, args.repoId)
      if (!repo) {
        return {
          repoId: args.repoId,
          authoritative: false,
          source: 'metadata-fallback',
          worktrees: []
        }
      }
      const connectionId = getRepoDialableSshTargetId(repo)
      const authority = connectionId ? { ...getSshProviderAuthority(connectionId) } : undefined
      const result = await settleLocalDetectedListingWithin(
        listDetectedWorktreesForCapturedRepo(
          store,
          repo,
          () =>
            isCapturedRepoCurrent(store, repo) &&
            (!connectionId || (authority !== undefined && isCurrentSshProviderAuthority(authority)))
        ),
        DETECTED_WORKTREE_PROVIDER_TIMEOUT_MS,
        () => warnLocalListingUnsettled(repo.id)
      )

      dropWorkspacesTheListingInvalidates(store, result)

      return result && !('providerAbortStatus' in result)
        ? withAbsenceReasons(store, repo, result)
        : {
            repoId: repo.id,
            authoritative: false,
            source: 'metadata-fallback',
            worktrees: []
          }
    }
  )

  ipc.handle(
    'worktrees:scanStartingWslDistro',
    async (_event, args: { repoId: string }): Promise<void> => {
      if (typeof args?.repoId === 'string') {
        await scanWorktreesStartingWslDistro(store, args.repoId)
      }
    }
  )

  ipc.handle(
    'worktrees:cancelListDetected',
    (event, args: { providerRequestId: ProviderRequestId }): void => {
      detectedWorktreeCancellations.cancel(event, args.providerRequestId)
    }
  )
}
