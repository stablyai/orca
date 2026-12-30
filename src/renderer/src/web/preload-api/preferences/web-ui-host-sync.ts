import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { callRuntimeEnvelope } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { createWebExplorerRootSync } from '../workspaces/web-explorer-root-sync'
import { omitPairingLocalUiFields } from '#shared/remote-runtime/pairing/pairing-local-ui-fields'
import { sendNewHostUiKeysApart, type UIUpdates } from './web-new-host-ui-keys'
import { createWebStatusBarCompat, webStatusBarHostKey } from './web-status-bar-compat'

type Host = NonNullable<ReturnType<typeof requireActiveEnvironmentOrNull>>

function matchesKnownRuntime(start: Host, current: Host | null): boolean {
  return (
    current !== null &&
    webStatusBarHostKey({ ...start, runtimeId: start.runtimeId ?? current.runtimeId }) ===
      webStatusBarHostKey(current)
  )
}

export function createWebUiHostSync() {
  const explorerRoots = createWebExplorerRootSync()
  const statusBarCompat = createWebStatusBarCompat()
  const isCurrent = (host: Host): boolean =>
    webStatusBarHostKey(host) === webStatusBarHostKey(requireActiveEnvironmentOrNull())
  let pendingWrite: Promise<void> | undefined

  const read = async () => {
    const start = requireActiveEnvironmentOrNull()
    if (!start) {
      return null
    }
    const response = await callRuntimeEnvelope(
      'ui.get',
      undefined,
      15_000,
      undefined,
      undefined,
      isCurrent
    )
    const result = unwrapRuntimeRpcResult(response)
    const current = requireActiveEnvironmentOrNull()
    if (
      !current ||
      !matchesKnownRuntime(start, current) ||
      response._meta?.runtimeId !== current.runtimeId
    ) {
      return null
    }
    statusBarCompat.observeHostRead(webStatusBarHostKey(current), result.ui)
    await explorerRoots.read(current.id, result.ui)
    return { host: current, ui: result.ui }
  }

  const write = (updates: UIUpdates): Promise<void> => {
    const start = requireActiveEnvironmentOrNull()
    const payload = omitPairingLocalUiFields(updates)
    explorerRoots.prepare(start?.id, payload)
    const send = async () => {
      let target = requireActiveEnvironmentOrNull()
      if (!start || !target || !matchesKnownRuntime(start, target)) {
        throw new Error('The paired runtime changed before saving UI preferences')
      }
      const assertTarget = () => {
        if (!target || !matchesKnownRuntime(target, requireActiveEnvironmentOrNull())) {
          throw new Error('The paired runtime changed before saving UI preferences')
        }
      }
      await sendNewHostUiKeysApart(payload, (part) =>
        statusBarCompat.send(webStatusBarHostKey(target), part, {
          isStillActive: () =>
            target !== null && matchesKnownRuntime(target, requireActiveEnvironmentOrNull()),
          sendRpc: async (params) => {
            const response = await callRuntimeEnvelope(
              'ui.set',
              params,
              15_000,
              undefined,
              assertTarget,
              isCurrent
            )
            const current = requireActiveEnvironmentOrNull()
            if (
              !target ||
              !current ||
              !matchesKnownRuntime(target, current) ||
              (response._meta?.runtimeId != null && response._meta.runtimeId !== current.runtimeId)
            ) {
              throw new Error('The paired runtime changed while saving UI preferences')
            }
            target = current
            return unwrapRuntimeRpcResult(response)
          }
        })
      )
      explorerRoots.acknowledge(start.id, payload)
      if (
        updates.explorerDisplayRootByWorktree !== undefined &&
        payload.explorerDisplayRootByWorktree === undefined
      ) {
        throw new Error('Explorer root preference is pending host support')
      }
    }
    // A compatibility retry of any earlier edit must finish before a later edit can win.
    const request = pendingWrite ? pendingWrite.then(send, send) : send()
    const queued = request.finally(() => {
      if (pendingWrite === queued) {
        pendingWrite = undefined
      }
    })
    pendingWrite = queued
    return queued
  }
  return { isCurrent, read, write }
}
