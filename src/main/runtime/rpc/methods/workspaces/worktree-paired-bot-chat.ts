import type { WorktreeBotChat } from '../../../../../shared/bots/worktree-bot-chat'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { preferredEndpoint } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { InvalidArgumentError } from '../../core'

export async function validatePairedBotChat(
  runtime: Pick<OrcaRuntimeService, 'showManagedWorktree' | 'callOrchestrationWorkerServer'>,
  params: { worktree: string; botChat: WorktreeBotChat }
): Promise<void> {
  const worktree = await runtime.showManagedWorktree(params.worktree)
  const link = worktree.crossStoreLineage
  const { homeInstallationId, homeWorkspaceId } = params.botChat
  if (
    !worktree.identity ||
    `identity:${worktree.identity.key}` !== params.worktree ||
    !worktree.instanceId ||
    link?.childInstanceId !== worktree.instanceId ||
    link.parent.installationId !== homeInstallationId ||
    link.parent.workspaceKey !== homeWorkspaceId ||
    folderWorkspaceKey(link.parent.instanceId) !== homeWorkspaceId
  ) {
    throw new InvalidArgumentError(
      'The workspace is no longer attached to this bot home on this host.'
    )
  }

  const unavailable = () =>
    new InvalidArgumentError(
      'This workspace host could not verify the bot home. Update both Orca runtimes, then on the workspace host add or re-pair the bot host in Remote Orca Servers using a fresh runtime pairing link.'
    )
  const environments = await listEnvironments(getAppEnvironment().getPath('userData')).catch(() => {
    throw unavailable()
  })
  const homes = environments.filter(
    (entry) =>
      preferredEndpoint(entry).hostDescriptor?.installationId === link.parent.installationId
  )
  if (homes.length !== 1) {
    throw unavailable()
  }
  const [home] = homes
  // The offer pins the installation to this key. Keep that key even if transport preparation re-pairs.
  const homePublicKey = preferredEndpoint(home).publicKeyB64
  const response = await runtime
    .callOrchestrationWorkerServer(home.id, 'bots.validateWorktreeChat', params, 5_000, undefined, {
      expectedEnvironmentPairingRevision: home.pairingRevision ?? home.createdAt,
      prepareGuard: async (connection) => {
        if (connection.hostPublicKeyB64 !== homePublicKey) {
          throw unavailable()
        }
        return () => true
      }
    })
    .catch(() => {
      throw unavailable()
    })
  if (
    typeof response !== 'object' ||
    response === null ||
    !('open' in response) ||
    typeof response.open !== 'boolean'
  ) {
    throw unavailable()
  }
  if (response.open !== true) {
    throw new InvalidArgumentError('Name an open chat of this bot from `orca bot chats`.')
  }
}
