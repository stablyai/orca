import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { afterEach, expect, it } from 'vitest'
import type { BackendDocumentBinding } from '../../shared/backend/backend-service-contract'
import type { BackendStreamFrame } from '../../shared/backend/backend-terminal-port-contract'
import { createPtyIpcSession } from '../ipc/pty/session'
import { wirePtyIpcSession } from '../ipc/pty/delivery/wire-session'
import { disposeActivePtyWindowHolders } from '../ipc/pty/delivery/pty-window-holder'
import { installPtyDeliveryAckIpc } from '../ipc/pty/ipc/delivery-ack-ipc'
import { getPtyIpc } from '../ipc/pty/pty-host-bindings'
import { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'
import {
  BackendTerminalDocumentRegistry,
  sendTerminalSideEffects
} from './backend-terminal-document-registry'

function document(webContentsId: number, windowKey: string): BackendDocumentBinding {
  return {
    webContentsId,
    windowKey,
    id: crypto.randomUUID(),
    role: 'main',
    trust: 'full',
    incarnation: 'one'
  }
}

afterEach(disposeActivePtyWindowHolders)

it('releases only the reloading holder’s debt, preserves its PTYs and falls back on close', () => {
  const session = createPtyIpcSession({})
  wirePtyIpcSession(session)
  const registry = new BackendTerminalDocumentRegistry(session)
  const main = document(1, 'main')
  const second = document(2, 'secondary')
  const replacement = document(2, 'secondary')
  registry.admit(main, () => true)
  registry.admit(second, () => true)
  expect(registry.movePtyToWindow('a', 'secondary')).toBe(true)
  expect(registry.movePtyToWindow('a', 'missing')).toBe(false)
  const send = (id: string): boolean => session.sendPtyDataToRenderer(id, { id, data: 'xyz' })
  send('a')
  send('b')
  expect(session.rendererInFlightTotalChars).toBe(6)
  registry.onRetire(second, 'replaced')
  expect(session.rendererInFlightTotalChars).toBe(3)
  expect(session.ptyWindowHolders.resolveLiveSlot('a')).toBeNull()
  registry.admit(replacement, () => true)
  registry.onRetire(second, 'closed')
  expect(session.ptyWindowHolders.resolveLiveSlot('a')?.webContents).toBe(registry.sender(2))
  send('a')
  expect(session.rendererInFlightTotalChars).toBe(6)
  registry.onRetire(replacement, 'closed')
  expect(session.rendererInFlightTotalChars).toBe(3)
  expect(session.ptyWindowHolders.resolveLiveSlot('a')?.webContentsId).toBe(1)
  registry.onRetire(main, 'replaced')
  registry.closeRetired(main.id)
  expect(session.ptyWindowHolders.getDefaultSlot()).toBeNull()
})

it('shares one holder identity for control and direct calls, data, side effects and ACKs', async () => {
  const session = createPtyIpcSession({})
  wirePtyIpcSession(session)
  const host = createBackendTerminalIpcHost()
  try {
    host.desktopTerminal.onInstalled(session)
    installPtyDeliveryAckIpc(session)
    const binding = document(1, 'main')
    const frames: BackendStreamFrame[] = []
    host.direct.onAdmit(binding, (frame) => {
      frames.push(frame)
      return true
    })
    const sender = session.ptyWindowHolders.getDefaultSlot()!.webContents
    const signal = new AbortController().signal
    getPtyIpc().handle('pty:attachPane', (event) => event.sender)
    getPtyIpc().handle('pty:writeAccepted', (event) => event.sender)
    expect(await host.invoke({ channel: 'pty:attachPane', senderId: 1, args: [] }, signal)).toBe(
      sender
    )
    expect(await host.direct.invoke(binding, 'pty:writeAccepted', {}, signal)).toBe(sender)
    host.direct.onStream(binding, { t: 'pty', c: 'pty:rendererDispatcherReady' })
    expect(session.ptyWindowHolders.getDefaultSlot()?.dispatcherReady).toBe(true)
    const payload = { id: 'a', data: 'hello' }
    const batch = { ptyId: 'a', seq: 1, facts: [] }
    session.sendPtyDataToRenderer('a', payload)
    sendTerminalSideEffects({ ...batch, ptyId: 'person:f-1:bot-1:usr_mate@@serve-2' })
    sendTerminalSideEffects(batch)
    expect(frames).toEqual([
      { t: 'pty', c: 'pty:data', p: payload },
      { t: 'pty', c: 'pty:sideEffect', p: batch }
    ])
    const ack = { t: 'pty', c: 'pty:ackData', p: { id: 'a', processedChars: 5 } } as const
    for (const role of ['popout', 'space'] as const) {
      const denied = { ...binding, role, trust: 'companion' as const }
      host.direct.onAdmit(denied, () => true)
      host.direct.onStream(denied, ack)
      await expect(host.direct.invoke(denied, 'pty:writeAccepted', {}, signal)).rejects.toThrow()
    }
    expect(session.rendererInFlightTotalChars).toBe(5)
    host.direct.onStream(binding, ack)
    expect(session.rendererInFlightTotalChars).toBe(0)
  } finally {
    host.dispose()
    if (session.flushTimer) {
      clearTimeout(session.flushTimer)
    }
  }
})

it('publishes runtime facts while a full desktop window holds the terminal', () => {
  const runtime = new OrcaRuntimeService(null, undefined, {
    onTerminalSideEffects: sendTerminalSideEffects
  })
  const session = createPtyIpcSession({ runtime })
  wirePtyIpcSession(session)
  const registry = new BackendTerminalDocumentRegistry(session)
  const main = document(1, 'main')
  const second = document(2, 'secondary')
  const frames: BackendStreamFrame[] = []
  const send = (frame: BackendStreamFrame): boolean => {
    frames.push(frame)
    return true
  }
  const ptyId = 'folder:f-1@@serve-1'
  const bell = (): void => runtime.emitDaemonPtyTransientFact(ptyId, { kind: 'bell' })
  try {
    bell()
    registry.admit(main, () => true)
    registry.admit(second, send)
    registry.bindPtyToWindow(ptyId, 'secondary')
    registry.onRetire(main, 'closed')
    runtime['setTerminalSideEffectConsumerAvailable'](false)
    bell()
    expect(frames).toEqual([
      { t: 'pty', c: 'pty:sideEffect', p: { ptyId, seq: 0, facts: [{ kind: 'bell' }] } }
    ])
    registry.onRetire(second, 'replaced')
    expect(runtime['terminalSideEffectLocalConsumerAvailable']).toBe(false)
    bell()
    expect(frames).toHaveLength(1)
  } finally {
    registry.dispose()
  }
})
