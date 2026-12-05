import type { PreloadApi } from '../../../../../preload/api-types'
import {
  omitPairingLocalUiFields,
  type PairedUiState
} from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { callRuntimeEnvelope } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { createWebExplorerRootSync } from '../workspaces/web-explorer-root-sync'

type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]
type WebEnvironment = ReturnType<typeof requireActiveEnvironmentOrNull>

function samePairing(a: WebEnvironment, b: WebEnvironment): boolean {
  return (
    a?.id === b?.id && (a?.pairingRevision ?? a?.createdAt) === (b?.pairingRevision ?? b?.createdAt)
  )
}

function sameRuntime(a: WebEnvironment, b: WebEnvironment): boolean {
  return samePairing(a, b) && a?.runtimeId === b?.runtimeId
}

// The first RPC can assign a runtime ID to a fresh pairing.
function matchesKnownRuntime(start: WebEnvironment, current: WebEnvironment): boolean {
  return (
    samePairing(start, current) &&
    (start?.runtimeId == null || start.runtimeId === current?.runtimeId)
  )
}

export function createWebUiHostSync() {
  const explorerRoots = createWebExplorerRootSync()
  let devinStatusBarHost:
    | { environment: NonNullable<WebEnvironment>; supported: boolean }
    | undefined
  let hostWrite: Promise<void> | undefined
  const isCurrent = (environment: WebEnvironment) =>
    sameRuntime(environment, requireActiveEnvironmentOrNull())
  const readHostUI = async (environment: WebEnvironment) => {
    const cached = devinStatusBarHost
    try {
      const response = await callRuntimeEnvelope<{
        ui: PairedUiState
        supportsDevinStatusBar?: boolean
      }>('ui.get', undefined, 15_000, isCurrent)
      const result = unwrapRuntimeRpcResult(response)
      const current = requireActiveEnvironmentOrNull()
      if (
        !current ||
        !matchesKnownRuntime(environment, current) ||
        response._meta?.runtimeId !== current.runtimeId
      ) {
        throw new Error('The paired Orca server changed while loading UI preferences')
      }
      return {
        ui: result.ui,
        environment: current,
        supported: result.supportsDevinStatusBar === true
      }
    } catch (error) {
      // A failed read cannot confirm the host is still legacy after a reconnect.
      if (
        cached?.supported === false &&
        devinStatusBarHost === cached &&
        sameRuntime(cached.environment, environment)
      ) {
        devinStatusBarHost = undefined
      }
      throw error
    }
  }
  const sendHostUpdatesWithAck = (updates: UIUpdates): Promise<void> => {
    const environment = requireActiveEnvironmentOrNull()
    const environmentId = environment?.id
    const hostUpdates = omitPairingLocalUiFields(updates)
    explorerRoots.prepare(environmentId, hostUpdates)
    const send = async () => {
      unwrapRuntimeRpcResult(await callRuntimeEnvelope('ui.set', hostUpdates, 15_000, isCurrent))
      explorerRoots.acknowledge(environmentId, hostUpdates)
      if (
        updates.explorerDisplayRootByWorktree !== undefined &&
        hostUpdates.explorerDisplayRootByWorktree === undefined
      ) {
        throw new Error('Explorer root preference is pending host support')
      }
    }
    // Any ui.set payload can share fields with a write waiting for a capability read.
    const write = async () => {
      const current = requireActiveEnvironmentOrNull()
      if (!matchesKnownRuntime(environment, current)) {
        throw new Error('The paired Orca server changed before saving UI preferences')
      }
      if (
        hostUpdates.statusBarItems === undefined &&
        hostUpdates._devinStatusBarDefaultAdded === undefined
      ) {
        return send()
      }
      let capability = devinStatusBarHost
      if (!capability || !sameRuntime(capability.environment, current)) {
        const probe = await readHostUI(current)
        if (!isCurrent(probe.environment)) {
          throw new Error('The paired Orca server changed before saving status bar preferences')
        }
        capability = { environment: probe.environment, supported: probe.supported }
        devinStatusBarHost = capability
      }
      if (!capability.supported) {
        // Old hosts reject the unknown key and discard lists containing an unknown item.
        delete hostUpdates._devinStatusBarDefaultAdded
        if (hostUpdates.statusBarItems?.includes('devin')) {
          hostUpdates.statusBarItems = hostUpdates.statusBarItems.filter((item) => item !== 'devin')
        }
      }
      await send()
    }
    const request = hostWrite ? hostWrite.then(write, write) : write()
    const pending = request.finally(() => {
      if (hostWrite === pending) {
        hostWrite = undefined
      }
    })
    hostWrite = pending
    return pending
  }
  return {
    isCurrent,
    read: async () => {
      const result = await readHostUI(requireActiveEnvironmentOrNull())
      if (!isCurrent(result.environment)) {
        return null
      }
      devinStatusBarHost = { environment: result.environment, supported: result.supported }
      await explorerRoots.read(result.environment.id, result.ui)
      return result
    },
    write: sendHostUpdatesWithAck
  }
}
