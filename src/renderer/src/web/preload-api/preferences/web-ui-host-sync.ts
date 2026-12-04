import type { PreloadApi } from '../../../../../preload/api-types'
import {
  omitPairingLocalUiFields,
  type PairedUiState
} from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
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

export function createWebUiHostSync() {
  const explorerRoots = createWebExplorerRootSync()
  let devinStatusBarHost:
    | { environment: NonNullable<WebEnvironment>; supported: boolean }
    | undefined
  let statusBarWrite: Promise<void> | undefined
  const readHostUI = async (environment: WebEnvironment) => {
    const cached = devinStatusBarHost
    const result = await callRuntimeResult<{
      ui: PairedUiState
      supportsDevinStatusBar?: boolean
    }>('ui.get', undefined, 15_000).catch((error: unknown) => {
      // A failed read cannot confirm the host is still legacy after a reconnect.
      if (
        cached?.supported === false &&
        devinStatusBarHost === cached &&
        sameRuntime(cached.environment, environment)
      ) {
        devinStatusBarHost = undefined
      }
      throw error
    })
    const current = requireActiveEnvironmentOrNull()
    if (!samePairing(environment, current)) {
      throw new Error('The paired Orca server changed while loading UI preferences')
    }
    return {
      ui: result.ui,
      environment: current,
      supported: result.supportsDevinStatusBar === true
    }
  }
  const sendHostUpdatesWithAck = (updates: UIUpdates): Promise<void> => {
    const environment = requireActiveEnvironmentOrNull()
    const environmentId = environment?.id
    const hostUpdates = omitPairingLocalUiFields(updates)
    explorerRoots.prepare(environmentId, hostUpdates)
    const send = async () => {
      await callRuntimeResult('ui.set', hostUpdates, 15_000)
      explorerRoots.acknowledge(environmentId, hostUpdates)
      if (
        updates.explorerDisplayRootByWorktree !== undefined &&
        hostUpdates.explorerDisplayRootByWorktree === undefined
      ) {
        throw new Error('Explorer root preference is pending host support')
      }
    }
    if (
      hostUpdates.statusBarItems === undefined &&
      hostUpdates._devinStatusBarDefaultAdded === undefined
    ) {
      return send()
    }

    // Keep edits in order when the first write has to wait for a capability read.
    const write = async () => {
      if (!sameRuntime(environment, requireActiveEnvironmentOrNull())) {
        throw new Error('The paired Orca server changed before saving status bar preferences')
      }
      let capability = devinStatusBarHost
      if (!capability || !sameRuntime(capability.environment, environment)) {
        const probe = await readHostUI(environment)
        if (
          !environment ||
          !sameRuntime(environment, probe.environment) ||
          !sameRuntime(environment, requireActiveEnvironmentOrNull())
        ) {
          throw new Error('The paired Orca server changed before saving status bar preferences')
        }
        capability = { environment, supported: probe.supported }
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
    const request = statusBarWrite ? statusBarWrite.then(write, write) : write()
    const pending = request.finally(() => {
      if (statusBarWrite === pending) {
        statusBarWrite = undefined
      }
    })
    statusBarWrite = pending
    return pending
  }
  const isCurrent = (environment: WebEnvironment) =>
    sameRuntime(environment, requireActiveEnvironmentOrNull())
  return {
    isCurrent,
    read: async () => {
      const result = await readHostUI(requireActiveEnvironmentOrNull())
      if (!isCurrent(result.environment)) {
        return null
      }
      if (result.environment) {
        devinStatusBarHost = { environment: result.environment, supported: result.supported }
      }
      await explorerRoots.read(result.environment?.id, result.ui)
      return result
    },
    write: sendHostUpdatesWithAck
  }
}
