import { statSync } from 'node:fs'
import { trustDirectoryId } from '../../../agent-launch/trust/workspace-trust-directory'
import { isAbsentTrustPath } from '../../../agent-launch/trust/agent-trust-path-absence'
import { hasCustomCodexHomeOverrideForLaunch } from '../../configuration/homes/codex-real-home-path'
import { syncSystemCodexResourcesIntoManagedHome } from '../../configuration/homes/codex-home-paths'
import { assertNamedCodexHome } from './codex-project-trust-home-guard'
import { parentPort, workerData } from 'node:worker_threads'
import {
  runCodexHookPassRequest,
  toTransportedError
} from '../../hooks/installation/codex-hook-pass-worker'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import {
  grantCodexProjectTrust,
  listCodexProjectTrustOwnedConfigs,
  removeOrcaCreatedProjectTrust
} from './codex-project-trust-transaction'
import { adoptCredentialGatewayUserDataPath } from '../../configuration/homes/codex-credential-gateway-home'
import {
  listAntigravityTrustOwnedConfigs,
  removeOrcaCreatedAntigravityTrust
} from '../../../agent-launch/trust/antigravity-workspace-trust-removal'
import type {
  CodexProjectTrustWorkerRequest,
  CodexProjectTrustWorkerResponse
} from './codex-project-trust-worker-protocol'

export function handleCodexProjectTrustRequest(
  request: CodexProjectTrustWorkerRequest
): CodexProjectTrustWorkerResponse | Promise<CodexProjectTrustWorkerResponse> {
  try {
    const checkout = 'absentCheckout' in request && request.absentCheckout
    const current = () => !checkout || performance.now() < checkout.expiresAt
    if (!current()) {
      return { id: request.id, ok: true }
    }
    // Read settings first so a replacement during that read keeps its approval.
    const stillRemoved = checkout
      ? () => current() && isAbsentTrustPath(checkout.path) && current()
      : undefined
    switch (request.kind) {
      case 'homeOverride':
        return {
          id: request.id,
          ok: true,
          homeOverride: hasCustomCodexHomeOverrideForLaunch(request.env)
        }
      case 'idle':
        return { id: request.id, ok: true }
      case 'mirrorResources':
        assertNamedCodexHome(request.guard)
        syncSystemCodexResourcesIntoManagedHome(request.guard.account.managedHomePath)
        return { id: request.id, ok: true }
      case 'hookPass':
        return runCodexHookPassRequest(request).then(
          (hookPass) => ({ id: request.id, ok: true, hookPass }),
          (error: unknown) => ({ id: request.id, ok: false, error: toTransportedError(error) })
        )
      case 'grant': {
        const sameDirectory = request.directoryId
          ? () =>
              request.directoryId ===
              trustDirectoryId(statSync(request.workspacePath, { bigint: true }))
          : undefined
        if (!sameDirectory || sameDirectory()) {
          grantCodexProjectTrust(
            request.configFiles,
            request.workspacePath,
            request.ledgerPath,
            sameDirectory
          )
        }
        return { id: request.id, ok: true }
      }
      case 'listOwnedConfigs':
        return {
          id: request.id,
          ok: true,
          configFiles: listCodexProjectTrustOwnedConfigs(request.projectPath, request.ledgerPath)
        }
      case 'removeOwned':
        removeOrcaCreatedProjectTrust(
          request.configPath,
          request.projectPath,
          request.ledgerPath,
          stillRemoved
        )
        return { id: request.id, ok: true }
      case 'listAntigravityOwned':
        return {
          id: request.id,
          ok: true,
          configFiles: listAntigravityTrustOwnedConfigs(request.ledgerPath, request.workspacePath)
        }
      case 'removeAntigravityOwned':
        removeOrcaCreatedAntigravityTrust(
          request.ledgerPath,
          request.workspacePath,
          request.settingsPath,
          stillRemoved
        )
        return { id: request.id, ok: true }
    }
  } catch (error) {
    return { id: request.id, ok: false, error: toTransportedError(error) }
  }
}

// Imported without a parent port only by its test fixture.
const port = parentPort
if (port) {
  installWorkerSendLedger('orca-codex-project-trust')
  adoptMainResourcesPath()
  adoptMainUserDataPath()
  port.on('message', async (request: CodexProjectTrustWorkerRequest) => {
    port.postMessage(await handleCodexProjectTrustRequest(request))
  })
}

/** Windows hook commands name a bundled binary under resources; it must match main's spelling. */
function adoptMainResourcesPath(): void {
  const data: unknown = workerData
  const resourcesPath =
    data && typeof data === 'object' && 'resourcesPath' in data ? data.resourcesPath : undefined
  if (typeof resourcesPath === 'string' && !('resourcesPath' in process)) {
    Object.defineProperty(process, 'resourcesPath', { value: resourcesPath })
  }
}

/** Without it the hook pass mirrors ~/.codex over a credential gateway home's provider config. */
function adoptMainUserDataPath(): void {
  const data: unknown = workerData
  const userDataPath =
    data && typeof data === 'object' && 'userDataPath' in data ? data.userDataPath : undefined
  if (typeof userDataPath === 'string') {
    adoptCredentialGatewayUserDataPath(userDataPath)
  }
}
