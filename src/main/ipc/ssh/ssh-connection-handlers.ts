import type { RegisterSshRequest } from '../../ssh/application/ssh-application-requests'
import {
  setSshTargetRegistryHandlers,
  getSshTargetRegistryStore
} from '../../ssh/targets/ssh-target-registry'
import {
  assertSshConnectsNotFenced,
  connectInFlight,
  runSshTestConnectionProbe
} from '../../ssh/connection/ssh-connect-attempt-registry'
import { connectTarget, legacyRelayBridgeRecoveryHooks } from './ssh-connect-flow'
import { connectionManager } from '../../ssh/application/ssh-application-context'
import { installManagedOrcadMigrationRecoveryHost } from '../../runtime/environments/managed-orcad/managed-orcad-migration-recovery'
import { publishHostServerStatus } from '../../runtime/environments/managed-orcad/runtime-environment-managed-tunnel'
import { noteAutomationsLeftDisabled } from '../../runtime/environments/managed-orcad/managed-server-notes-over-setup'
import { getPublicSshState } from '../../ssh/application/ssh-renderer-broadcast'
import { disconnectSshHostForUser } from '../../ssh/application/ssh-host-user-disconnect'
import { describeRejectedSshConnect } from '../../ssh/connection/ssh-connect-failure-next-step'
import {
  clearSshCredentialDeclined,
  isSshCredentialDeclined
} from '../../ssh/authentication/ssh-credential-decline'

export function registerSshConnectionHandlers(handle: RegisterSshRequest): void {
  const dialTarget: typeof connectTarget = (targetId, options) => connectTarget(targetId, options)
  setSshTargetRegistryHandlers({
    connect: dialTarget,
    getState: (targetId: string) => getPublicSshState(targetId)
  })
  installManagedOrcadMigrationRecoveryHost({
    ...legacyRelayBridgeRecoveryHooks(),
    isConnectInFlight: (targetId) => connectInFlight.has(targetId),
    isTransportConnected: (targetId) =>
      connectionManager?.getState(targetId)?.status === 'connected',
    connectAutomatic: (targetId) => dialTarget(targetId, { automatic: true }),
    publishAutomationsLeftDisabled: (targetId, environmentId, automationsLeftDisabled) => {
      if (connectionManager?.getState(targetId)?.status === 'disconnected') {
        return
      }
      const status = noteAutomationsLeftDisabled(targetId, environmentId, automationsLeftDisabled)
      if (status) {
        publishHostServerStatus(targetId, status)
      }
    }
  })

  handle('ssh:connect', async (args: { targetId: string; automatic?: boolean }) => {
    return connectTarget(args.targetId, { automatic: args.automatic === true })
  })

  handle('ssh:disconnect', async (args: { targetId: string }) => {
    await disconnectSshHostForUser(args.targetId)
  })

  handle('ssh:getState', (args: { targetId: string }) => {
    return getPublicSshState(args.targetId)
  })

  // Auto-connect callers need to avoid prompts when credentials were declined or are no longer cached.
  handle('ssh:needsPassphrasePrompt', (args: { targetId: string }) => {
    if (isSshCredentialDeclined(args.targetId)) {
      return true
    }
    const target = getSshTargetRegistryStore()!.getTarget(args.targetId)
    if (!target?.lastRequiredPassphrase) {
      return false
    }
    return !connectionManager!.hasCachedCredential(target)
  })

  handle('ssh:testConnection', async (args: { targetId: string }) => {
    const target = getSshTargetRegistryStore()!.getTarget(args.targetId)
    if (!target) {
      throw new Error(`SSH target "${args.targetId}" not found`)
    }
    clearSshCredentialDeclined(args.targetId)

    // Probe disconnect would tear down an active connect; join its attempt instead.
    const inFlight = connectInFlight.get(args.targetId)
    if (inFlight) {
      try {
        const state = await inFlight.promise
        return { success: true, state }
      } catch (err) {
        return { success: false, error: describeRejectedSshConnect(err) }
      }
    }

    // Track probe completion so shutdown can join its otherwise sessionless transport.
    const probe = runSshTestConnectionProbe(args.targetId, async () => {
      // Do not open probe transports after the shutdown drain.
      assertSshConnectsNotFenced()
      // Probing a user-disconnected host must leave it disconnected.
      const conn = await connectionManager!.connect(target, { probe: true })
      const state = conn.getState()
      await connectionManager!.disconnect(args.targetId)
      return state
    })
    try {
      return { success: true, state: await probe }
    } catch (err) {
      return { success: false, error: describeRejectedSshConnect(err) }
    }
  })
}
