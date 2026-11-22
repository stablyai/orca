// Wires the pairing recovery (cloud-pairing-recovery.ts) to this process: which environments
// are cloud workspaces, the grant call, the same-server repair and the window notice.
import { app, BrowserWindow } from 'electron'
import { resolveEnvironment } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { cloudSandboxIdForEnvironment } from '../hosted-sandbox/hosted-remote-desktop'
import { verifyAndRepairRuntimeEnvironmentFromPairingCode } from '../ipc/runtime-environments/pairing/runtime-environment-pairing-verification'
import { invalidateRuntimeEnvironmentTransport } from '../ipc/runtime-environments/runtime-environments'
import { setRuntimeEnvironmentRejectionObserver } from '../ipc/runtime-environments/runtime-environment-rejection-observer'
import {
  readActiveAccountBindings,
  rebindCloudPairingGrant
} from '../ipc/cloud-workspaces-pairings'
import type { CloudWorkspacesService } from './cloud-workspaces-service'
import { createCloudPairingRecovery } from './cloud-pairing-recovery'
import { createCloudRecoveryGrantsStore } from './cloud-recovery-grants-store'
import { CLOUD_BOTS_IPC_CHANNELS } from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import {
  botWorkspaceSessions,
  setBotWorkspaceRecoveryHooks
} from '../cloud-bots/bot-workspace-sessions'

const CLOUD_ACCESS_LOST_CHANNEL = 'cloudWorkspaces:accessLost'

export function installCloudPairingRecovery(
  getService: () => Promise<CloudWorkspacesService | null>
): void {
  const userDataPath = (): string => app.getPath('userData')
  const recoveryGrants = createCloudRecoveryGrantsStore(userDataPath())
  const recovery = createCloudPairingRecovery({
    recordedGrant: (sandboxId) => recoveryGrants.get(sandboxId),
    recordGrant: (sandboxId, grantId) => recoveryGrants.set(sandboxId, grantId),
    target: async (environmentId) => {
      const sandboxId = cloudSandboxIdForEnvironment(userDataPath(), environmentId)
      if (!sandboxId) {
        return null
      }
      const binding = Object.entries(await readActiveAccountBindings()).find(
        ([, b]) => b.environmentId === environmentId
      )
      return binding
        ? { sandboxId, kind: 'paired', grantId: binding[1].grantId }
        : { sandboxId, kind: 'owned', grantId: null }
    },
    revision: async (environmentId) => {
      try {
        const environment = await resolveEnvironment(userDataPath(), environmentId)
        return environment.pairingRevision ?? environment.createdAt
      } catch {
        return null
      }
    },
    openGrant: async (sandboxId) => {
      // A taken-over bot workspace re-grants with its access assertions (cloud bots).
      const bot = await botWorkspaceSessions()?.grantFor(sandboxId)
      if (bot) {
        return bot
      }
      const s = await getService().catch(() => null)
      return s ? s.openGrant(sandboxId) : { ok: false, error: 'not_configured' }
    },
    repair: async (environmentId, pairingCode) => {
      const result = await verifyAndRepairRuntimeEnvironmentFromPairingCode(
        userDataPath(),
        { selector: environmentId, pairingCode },
        { allowCloudWorkspace: true }
      )
      if (result.ok) {
        return 'saved'
      }
      // The link is for another host (saved key or reached host differs): no retry can fix it.
      return result.kind === 'different-server' || result.kind === 'host-identity-mismatch'
        ? 'wrong_server'
        : 'failed'
    },
    bind: (sandboxId, _environmentId, grantId) => rebindCloudPairingGrant(sandboxId, grantId),
    revokeGrant: async (sandboxId, grantId) => {
      await (await getService().catch(() => null))?.revokeGrant(sandboxId, grantId)
    },
    invalidate: (environmentId) => invalidateRuntimeEnvironmentTransport(environmentId),
    onAccessLost: async (environmentId, sandboxId) => {
      if (await botWorkspaceSessions()?.accessLost(environmentId, sandboxId)) {
        return
      }
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(CLOUD_ACCESS_LOST_CHANNEL, { environmentId, sandboxId })
        }
      }
    }
  })
  setBotWorkspaceRecoveryHooks({
    environmentsBySandbox: async () =>
      new Map(
        Object.entries(await readActiveAccountBindings()).map(([sandboxId, binding]) => [
          sandboxId,
          binding.environmentId
        ])
      ),
    recover: (environmentId) => recovery.recover(environmentId),
    closeSession: (environmentId) => invalidateRuntimeEnvironmentTransport(environmentId),
    notifyEnded: (environmentId, target) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(CLOUD_BOTS_IPC_CHANNELS.takeoverEnded, {
            environmentId,
            ...target
          })
        }
      }
    }
  })
  setRuntimeEnvironmentRejectionObserver((environmentId, error) => {
    // A bot workspace checks access before any reconnect (a revoke only drops the connection).
    if (botWorkspaceSessions()?.noteFailure(environmentId)) {
      return
    }
    recovery.noteRejected(environmentId, error.code, error.message)
  })
}
