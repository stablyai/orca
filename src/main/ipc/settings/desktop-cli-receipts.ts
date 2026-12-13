import { join } from 'node:path'
import { ipcMain } from 'electron'
import { evaluateRuntimeCompat } from '../../../shared/remote-runtime/protocol/protocol-compat'
import {
  MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../shared/remote-runtime/protocol/protocol-version'
import {
  DesktopReceiptInbox,
  type ReceiptTarget
} from '../../agent-cli-update/desktop-receipt-inbox'
import { onAgentCliUpdateFinished } from '../../agent-cli-update/agent-cli-update-events'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getPublishedHostDescriptor } from '../../runtime/hosts/platform-probe/host-descriptor'
import { onRuntimeEnvironmentRemoved } from '../runtime-environments/catalog/runtime-environment-removal-hooks'
import { sharedControlConnections } from '../runtime-environments/connections/runtime-environment-connection-caches'
import { getRuntimeEnvironmentTransportGeneration as generation } from '../runtime-environments/connections/runtime-environment-transport-generation'
import { isTrustedUIRendererMainFrame, sendToTrustedUIRenderer } from '../ui'
import { receiptFeed } from './receipt-feed'

export function registerDesktopReceipts(runtime: OrcaRuntimeService) {
  const root = getProfileUserDataPath()
  const active = () => root === getProfileUserDataPath()
  const changed = () => sendToTrustedUIRenderer('agentCliAutoUpdate:receiptsChanged', null)
  const inbox = new DesktopReceiptInbox(join(root, 'cli-notices.json'), changed, active)
  const warn = (e: unknown) => console.warn('[CLI receipts] unavailable', e)
  const local = async () => {
    const id =
      getPublishedHostDescriptor(runtime.getRuntimeId())?.installationId ??
      (await runtime.readStoreInstallationId())
    if (id && runtime.getStatus().capabilities?.includes('agent-cli-receipts.v1')) {
      const runner = await runtime.agentCliAutoUpdate().get()
      const call: ReceiptTarget['call'] = (r, check) =>
        !r ? runner.receipts() : check ? runner.autoResult(r.requestId) : runner.autoRun(r)
      await inbox.connect('', { env: '', id, current: active, call }, runner.token())
    }
  }
  void local().catch(warn)
  onAgentCliUpdateFinished(() => inbox.invalidate(''))
  onRuntimeEnvironmentRemoved(
    (env) => void inbox.connect(env, undefined, undefined, true).catch(warn)
  )
  receiptFeed.finished = (env) => inbox.invalidate(env)
  receiptFeed.status = (s) => {
    const { environmentId: env, status, verification, transport } = s
    const id = status?.hostDescriptor?.installationId
    const socket = sharedControlConnections.get(env)?.connection
    if (
      !status ||
      !id ||
      s.sharedHost ||
      s.retired ||
      verification !== 'verified' ||
      transport !== 'ready' ||
      !socket?.isReady() ||
      !status.capabilities?.includes('agent-cli-receipts.v1') ||
      evaluateRuntimeCompat({
        clientProtocolVersion: RUNTIME_PROTOCOL_VERSION,
        minCompatibleServerProtocolVersion: MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
        serverProtocolVersion: status.runtimeProtocolVersion ?? status.protocolVersion,
        serverMinCompatibleClientProtocolVersion:
          status.minCompatibleRuntimeClientVersion ?? status.minCompatibleMobileVersion
      }).kind === 'blocked'
    ) {
      return void inbox.connect(env).catch(warn)
    }
    const epoch = generation(env),
      seq = socket.socketGeneration.peek()
    const current = () =>
      generation(env) === epoch && socket.isReady() && socket.socketGeneration.peek() === seq
    const token = 'agentCliReceiptToken' in status ? status.agentCliReceiptToken : undefined
    const beforeSend = () => {
      if (!current()) {
        throw new Error('CLI host changed')
      }
    }
    const call: ReceiptTarget['call'] = async (r, check) => {
      const method = !r ? 'autoReceipts' : check ? 'autoResult' : 'autoRun'
      const name = `agentCliUpdate.${method}`
      const args = check ? { requestId: r?.requestId } : r
      const opts = { idlePassive: true, beforeSend }
      const response = await socket.request(name, args, 15000, undefined, undefined, opts)
      if (!response.ok || response._meta.runtimeId !== status.runtimeId) {
        throw new Error('CLI request unavailable')
      }
      return response.result
    }
    const hint = typeof token === 'string' ? token : undefined
    const pairing = JSON.stringify([s.pairingRevision, status.runtimeId])
    const target = { env, id, current, call, pairing }
    void inbox.connect(env, target, hint).catch(warn)
  }
  ipcMain.handle('agentCliAutoUpdate:receipts', (event, action, id, parent) => {
    if (!active() || !isTrustedUIRendererMainFrame(event)) {
      throw new Error('Desktop required')
    }
    if (action === 'mute' && typeof id === 'boolean') {
      return inbox.mute(id)
    }
    if (action === 'retry') {
      return inbox.retry(id, parent)
    }
    return inbox.read()
  })
}
