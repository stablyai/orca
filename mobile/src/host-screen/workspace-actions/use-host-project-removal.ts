import { useCallback } from 'react'
import * as z from 'zod'
import { MOBILE_PROJECT_REMOVAL_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { triggerError, triggerMediumImpact } from '../../platform/haptics/haptics'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import type { useMobileTranslation } from '../../i18n/use-mobile-translation'

// The host stops the project's terminals within 10 s before it answers; desktop's own budget for repo.rm.
const REMOVE_PROJECT_TIMEOUT_MS = 15_000

const repoRemove = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.remove',
    method: 'repo.rm',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('removed-repo', z.looseObject({ removed: z.literal(true) }))
  })
)

type Translate = ReturnType<typeof useMobileTranslation>

/** Desktop's Remove project for a phone row's project: Orca forgets it on that host; files stay on disk. */
export function useHostProjectRemoval(args: {
  clientForRow: (item: Worktree) => RpcClient | null
  fetchWorktrees: () => Promise<void>
  hostCapabilities: readonly string[]
  state: HostScreenState
}) {
  const { clientForRow, fetchWorktrees, hostCapabilities, state } = args
  const { setActionError, setLastKnownWorktrees, setServerWorkspaces, setWorktrees } = state
  // The desktop admits the phone's repo.rm; a relayed server's own repo.rm predates phones.
  const canRemoveProject = hostCapabilities.includes(MOBILE_PROJECT_REMOVAL_RUNTIME_CAPABILITY)

  const removeProject = useCallback(
    async (row: Worktree, hostName: string, t: Translate) => {
      const rowClient = clientForRow(row)
      if (!canRemoveProject || !rowClient) {
        triggerError()
        setActionError(
          canRemoveProject
            ? t('hostScreen.removeProject.unreachable', '{{host}} can’t be reached right now.', {
                host: hostName
              })
            : t(
                'hostScreen.removeProject.needsUpdate',
                'Update Orca on {{host}} to remove projects from your phone.',
                { host: hostName }
              )
        )
        return
      }
      try {
        repoRemove.interpret(
          await repoRemove.request(
            rowClient,
            { repo: `id:${row.repoId}` },
            { timeoutMs: REMOVE_PROJECT_TIMEOUT_MS }
          )
        )
        triggerMediumImpact()
        const sameProject = (entry: Worktree) =>
          entry.repoId === row.repoId && entry.hostId === row.hostId
        const drop = (list: readonly Worktree[]) => list.filter((entry) => !sameProject(entry))
        setWorktrees(drop)
        setLastKnownWorktrees(drop)
        setServerWorkspaces((prev) => ({ ...prev, worktrees: drop(prev.worktrees) }))
      } catch (error) {
        triggerError()
        const reason = error instanceof Error ? error.message : String(error)
        setActionError(
          `${t('hostScreen.removeProject.failed', 'Failed to remove project')}: ${reason}`
        )
      } finally {
        void fetchWorktrees()
      }
    },
    [canRemoveProject, clientForRow, fetchWorktrees]
  )

  return { removeProject }
}
