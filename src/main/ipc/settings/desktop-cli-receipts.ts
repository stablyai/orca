import { isTeammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { join } from 'node:path'
import { evaluateRuntimeStatusCompat } from '#shared/remote-runtime/protocol/protocol-compat'
import {
  DesktopReceiptInbox,
  notSent,
  type ReceiptTarget
} from '../../agent-cli-update/desktop-receipt-inbox'
import { onAgentCliUpdateFinished } from '../../agent-cli-update/agent-cli-update-events'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { agentCliAutoUpdate } from '../../runtime/construction/runtime-agent-cli-auto-update'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getPublishedHostDescriptor } from '../../runtime/hosts/platform-probe/host-descriptor'
import { onRuntimeEnvironmentRemoved } from '../../runtime/environments/catalog/runtime-environment-removal-hooks'
import { sharedControlConnections } from '../../runtime/environments/connections/runtime-environment-connection-caches'
import { getRuntimeEnvironmentTransportGeneration as generation } from '../../runtime/environments/connections/runtime-environment-transport-generation'
import { receiptFeed } from '../../runtime/environments/status/receipt-feed'

export function createDesktopReceipts(runtime: OrcaRuntimeService, changed: () => void) {
  const root = getProfileUserDataPath()
  let disposed = false
  const active = () => !disposed && root === getProfileUserDataPath()
  const inbox = new DesktopReceiptInbox(join(root, 'cli-notices.json'), changed, active)
  const warn = (e: unknown) => console.warn('[CLI receipts] unavailable', e)
  const local = async () => {
    const id =
      getPublishedHostDescriptor(runtime.parts.host.getRuntimeId())?.installationId ??
      (await runtime.parts.host.readStoreInstallationId())
    if (id && runtime.parts.host.getStatus().capabilities?.includes('agent-cli-receipts.v1')) {
      const runner = await agentCliAutoUpdate(runtime).get()
      const call: ReceiptTarget['call'] = (r, check) =>
        !r ? runner.receipts() : check ? runner.autoResult(r.requestId) : runner.autoRun(r)
      await inbox.connect('', { env: '', id, current: active, call }, runner.token())
    }
  }
  void local().catch(warn)
  const stopUpdates = onAgentCliUpdateFinished(
    () =>
      void local()
        .then(() => inbox.invalidate(''))
        .catch(warn)
  )
  const stopRemovals = onRuntimeEnvironmentRemoved(
    (env) => void inbox.connect(env, undefined, undefined, true).catch(warn)
  )
  const finished = (env: string) => inbox.invalidate(env)
  const hints = new WeakMap<object, string>()
  const statusChanged: NonNullable<typeof receiptFeed.status> = (s) => {
    const { environmentId: env, status, verification, transport } = s
    if (
      status &&
      verification === 'verified' &&
      'agentCliReceiptToken' in status &&
      typeof status.agentCliReceiptToken === 'string'
    ) {
      hints.set(status, status.agentCliReceiptToken)
    }
    const id = status?.hostDescriptor?.installationId
    const socket = sharedControlConnections.get(env)?.connection
    if (
      !status ||
      !id ||
      isTeammateViewOwner(env) ||
      s.sharedHost ||
      s.retired ||
      verification !== 'verified' ||
      transport !== 'ready' ||
      !socket?.isReady() ||
      !status.capabilities?.includes('agent-cli-receipts.v1') ||
      evaluateRuntimeStatusCompat(status).kind === 'blocked'
    ) {
      return void inbox.connect(env).catch(warn)
    }
    const epoch = generation(env),
      seq = socket.socketGeneration.peek()
    const current = () =>
      generation(env) === epoch && socket.isReady() && socket.socketGeneration.peek() === seq
    const beforeSend = () => {
      if (!current()) {
        throw new Error('CLI host changed')
      }
    }
    const call: ReceiptTarget['call'] = async (r, check) => {
      const method = !r ? 'autoReceipts' : check ? 'autoResult' : 'autoRun'
      const name = `agentCliUpdate.${method}`
      const args = check ? { requestId: r?.requestId } : r
      let dispatched = false
      const opts = {
        idlePassive: true,
        beforeSend,
        onDispatched: () => {
          dispatched = true
        }
      }
      const response = await socket
        .request(name, args, 15000, undefined, undefined, opts)
        .catch((error) => {
          throw dispatched ? error : notSent
        })
      if (!response.ok || response._meta.runtimeId !== status.runtimeId) {
        throw new Error('CLI request unavailable')
      }
      return response.result
    }
    const hint = hints.get(status)
    const pairing = JSON.stringify([s.pairingRevision, status.runtimeId])
    const target = { env, id, current, call, pairing }
    void inbox.connect(env, target, hint).catch(warn)
  }
  receiptFeed.finished = finished
  receiptFeed.status = statusChanged

  function handle(action: unknown, id?: unknown, parent?: unknown) {
    if (!active()) {
      throw new Error('Desktop required')
    }
    if (action === 'mute' && typeof id === 'boolean') {
      return inbox.mute(id)
    }
    if (action === 'retry' && typeof id === 'string' && typeof parent === 'string') {
      return inbox.retry(id, parent)
    }
    if (action !== 'read') {
      throw new Error('Invalid CLI receipt action')
    }
    return inbox.read()
  }

  return {
    handle,
    dispose() {
      disposed = true
      stopUpdates()
      stopRemovals()
      if (receiptFeed.status === statusChanged) {
        delete receiptFeed.status
        delete receiptFeed.finished
      }
    }
  }
}
