import type { WslMovePorts } from './wsl-move-windows'
import { z } from 'zod'
import type { OrcadStayedTabsImport } from '#shared/orcad-migration/orcad-stayed-tabs-import'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { ORCAD_MIGRATION_STAYED_TABS_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/orcad-runtime-capabilities'
import {
  readHostWorktreeListing,
  setWslHostWorktreeListingListener
} from '../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import type { Store } from '../../persistence/loading-store/store'
import { followStayingWorkspaces } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-staying-follow-up'
import { handOverStayingWorkspaces } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-staying-hand-over'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import {
  noteWslMoveStayedWorkspace,
  registerWslMoveStayedWorkspacesHandler
} from './wsl-move-stayed-workspaces-handler'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'

const HOST_CALL_TIMEOUT_MS = 15_000

const HostCapabilitiesSchema = lazyZodSchema(() =>
  z.object({ capabilities: z.array(z.string()).optional() })
)

const TabsAnswerSchema = lazyZodSchema(() =>
  z.object({
    state: z.enum(['imported', 'already-imported']),
    notTaken: z
      .array(
        z.object({
          kind: z.enum(['file', 'terminal', 'browser', 'text', 'other']),
          id: z.string(),
          reason: z.enum(['already-open', 'has-own-tabs', 'unsaved-text', 'unsupported', 'invalid'])
        })
      )
      .optional()
      // A newer host's reason: it took the tabs, and only what it left out is unknown.
      .catch(undefined)
  })
)

let stopFollowing: (() => void) | null = null

export function registerWslMoveStayingHandOver(
  store: Store,
  runtime: OrcaRuntimeService,
  { registrar, windows, userDataPath }: WslMovePorts
): void {
  registerWslMoveStayedWorkspacesHandler(registrar, windows)
  const callHost = (environmentId: string, method: string, params: unknown) =>
    callRuntimeEnvironment(
      userDataPath,
      environmentId,
      method,
      params,
      HOST_CALL_TIMEOUT_MS,
      undefined,
      undefined,
      { background: true, preparation: { wslStart: 'never', background: true } }
    )
  const ports = {
    userDataPath,
    profile: store,
    setHostName: async (environmentId: string, worktreeId: string, displayName: string) => {
      const response = await callHost(environmentId, 'worktree.set', {
        worktree: `id:${worktreeId}`,
        displayName,
        onlyIfNameAutomatic: true
      })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
    },
    sendTabs: async (environmentId: string, tabs: OrcadStayedTabsImport) => {
      const status = await callHost(environmentId, 'status.get', undefined)
      if (!status.ok) {
        throw new Error(status.error.message)
      }
      const { capabilities } = HostCapabilitiesSchema.parse(status.result)
      if (!capabilities?.includes(ORCAD_MIGRATION_STAYED_TABS_RUNTIME_CAPABILITY)) {
        return 'host-outdated' as const
      }
      const response = await callHost(environmentId, 'orcad.migration.importStayedTabs', tabs)
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      return TabsAnswerSchema.parse(response.result)
    },
    noteStayedWorkspace: noteWslMoveStayedWorkspace.bind(null, windows)
  }
  stopFollowing?.()
  const following = followStayingWorkspaces({
    handOver: (listing) =>
      handOverStayingWorkspaces(
        { ...ports, overlay: runtime.parts.layout.remoteServerLayouts.partitions.overlay },
        listing
      ),
    askHost: async (environmentId, repoId) =>
      // Nobody asked for this look, so it must not connect the host.
      (await getWslHostService()?.isConnected(environmentId))
        ? readHostWorktreeListing(
            environmentId,
            await callHost(environmentId, 'worktree.detectedList', { repo: repoId })
          )
        : null
  })
  stopFollowing = following.stop
  setWslHostWorktreeListingListener((listing) => void following.onListing(listing))
}
