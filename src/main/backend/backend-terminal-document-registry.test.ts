import { BackendTerminalPreview } from './backend-terminal-preview'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { afterEach, expect, it } from 'vitest'
import type { BackendDocumentBinding } from '../../shared/backend/backend-service-contract'
import type { BackendStreamFrame } from '../../shared/backend/backend-terminal-port-contract'
import { createPtyIpcSession } from '../ipc/pty/session'
import { wirePtyIpcSession } from '../ipc/pty/delivery/wire-session'
import { disposeActivePtyWindowHolders } from '../ipc/pty/delivery/pty-window-holder'
import { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'
import { BackendTerminalDocumentRegistry } from './backend-terminal-document-registry'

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

it('falls back to unheld when moving a PTY to a closed or retired main window, but not a missing secondary', () => {
  const session = createPtyIpcSession({})
  wirePtyIpcSession(session)
  const registry = new BackendTerminalDocumentRegistry(session)
  const main = document(1, 'main')
  const second = document(2, 'secondary')
  try {
    registry.admit(main, () => true)
    registry.admit(second, () => true)
    expect(registry.movePtyToWindow('pty-closed-main', 'secondary')).toBe(true)
    session.sendPtyDataToRenderer('pty-closed-main', { id: 'pty-closed-main', data: 'abcde' })
    expect(session.rendererInFlightTotalChars).toBe(5)

    // Close main: releasing a secondary window back to main must succeed via unheld fallback.
    registry.onRetire(main, 'closed')
    expect(registry.movePtyToWindow('pty-closed-main', 'missing')).toBe(false)
    expect(registry.movePtyToWindow('pty-closed-main', 'main')).toBe(true)
    expect(session.ptyWindowHolders.resolveLiveSlot('pty-closed-main')).toBeNull()
    expect(session.rendererInFlightTotalChars).toBe(0)

    // Retired (reloading) main also succeeds via unheld fallback.
    const mainReloading = document(3, 'main')
    registry.admit(mainReloading, () => true)
    expect(registry.movePtyToWindow('pty-retired-main', 'secondary')).toBe(true)
    registry.onRetire(mainReloading, 'replaced')
    expect(registry.movePtyToWindow('pty-retired-main', 'main')).toBe(true)
    expect(session.ptyWindowHolders.resolveLiveSlot('pty-retired-main')).toBeNull()
  } finally {
    registry.dispose()
  }
})

it('isolates preview output, credit and presence by admitted document lifetime', async () => {
  const runtime = new OrcaRuntimeService(null)
  const ptyId = 'folder:f-1@@serve-1'
  const snapshot = { data: 'start', cols: 80, rows: 24 }
  runtime.parts.screens.serializeTerminalBuffer = async () => snapshot
  const host = createBackendTerminalIpcHost()
  const previews = new BackendTerminalPreview(runtime)
  const direct = previews.withPty(host.direct)
  const main = document(1, 'main')
  const popout = { ...document(2, 'preview'), role: 'popout', trust: 'companion' } as const
  const space = { ...document(3, 'space'), role: 'space', trust: 'companion' } as const
  const frames: BackendStreamFrame[] = []
  const signal = new AbortController().signal
  const connect = (binding: BackendDocumentBinding) =>
    direct.invoke(binding, 'terminalPreview:connect', { ptyId }, signal)
  try {
    for (const binding of [main, popout, space]) {
      direct.onAdmit(binding, (frame) => {
        frames.push(frame)
        return true
      })
    }
    await expect(connect(space)).rejects.toThrow('unavailable')
    expect(runtime.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
    await expect(
      direct.invoke(
        main,
        'terminalPreview:connect',
        {
          ptyId: 'person:f-1:bot-1:usr_mate@@serve-2'
        },
        signal
      )
    ).resolves.toEqual({ snapshot: null, replay: [] })
    await expect(connect(main)).resolves.toEqual({ snapshot, replay: [] })
    direct.onRetire(main, 'closed')
    expect(runtime.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
    await expect(connect(popout)).resolves.toEqual({ snapshot, replay: [] })
    const data = 'x'.repeat(65536)
    runtime.parts.output.terminalStreamConsumers.publish(ptyId, data, () => ({}))
    runtime.parts.views.terminalSizes.events.notifyResize(ptyId, {
      cols: 90,
      rows: 25,
      displayMode: 'desktop',
      reason: 'resize'
    })
    expect(frames).toEqual([
      { t: 'tp', c: 'terminalPreview:data', p: { type: 'data', ptyId, data, bytes: 65536 } }
    ])
    direct.onStream(popout, { t: 'tp', c: 'terminalPreview:ack', p: { ptyId, bytes: 65536 } })
    expect(frames[1]).toEqual({ t: 'tp', c: 'terminalPreview:data', p: { type: 'resync', ptyId } })
    direct.onRetire(popout, 'replaced')
    expect(runtime.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
    const next = { ...popout, id: crypto.randomUUID() }
    direct.onAdmit(next, () => true)
    await connect(next)
    direct.onRetire(popout, 'closed')
    expect(runtime.hasRawTerminalViewSubscriber(ptyId)).toBe(true)
    direct.onStream(next, { t: 'tp', c: 'terminalPreview:unsubscribe', p: { ptyId } })
    expect(runtime.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
    await connect(next)
    previews.dispose()
    expect(runtime.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
  } finally {
    previews.dispose()
    host.dispose()
  }
})
