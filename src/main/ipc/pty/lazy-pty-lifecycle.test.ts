import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { afterEach, expect, it, vi } from 'vitest'
import { movePtyToWindow, resolvePtyHolderWindow } from './delivery/pty-window-holder'
import { createFakeProvider } from './delivery/pty-window-holder-test-harness'
import { attach, cleanup, id } from './lazy-pty-test-harness'
import {
  ptyIncarnationById,
  ptyOwnership,
  setAdoptedPtyOwnership
} from './provider/ownership-state'
import { setLocalPtyProvider } from './provider/registry'
import { rebindLocalProviderListeners } from './provider/listener-lifecycle'

afterEach(cleanup)

it.each(['import', 'startup'])(
  'never applies deferred controls to a successor during %s',
  async (phase) => {
    const gate = Promise.withResolvers<void>()
    const { main, ipc, controller, provider, kills } = await attach({
      awaitLocalPtyProviderStartup: () => gate.promise
    })
    if (phase === 'startup') {
      await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
    }
    ptyIncarnationById.set(id, 'A')
    const effects: string[] = []
    provider.clearBuffer = provider.resetInputModes = async () => {
      effects.push(ptyIncarnationById.get(id)!)
    }
    const pending = Promise.all([
      controller.clearBuffer!(id),
      controller.resetInputModes!(id),
      controller.stopAndWait!(id)
    ])
    ptyIncarnationById.set(id, 'B')
    gate.resolve()
    expect(await pending).toEqual([undefined, undefined, false])
    expect([...effects, ...kills]).toEqual([])
    expect(ptyIncarnationById.get(id)).toBe('B')
  }
)

it.each(['transfer', 'reload', 'reuse'])('refuses restart across %s', async (change) => {
  const { main, popout, ipc, kills } = await attach()
  ptyIncarnationById.set(id, 'A')
  const sender = change === 'transfer' ? popout.webContents : main.webContents
  const restart = ipc.invokeFrom(sender, 'pty:spawn', { replacesPtyId: id, cols: 80, rows: 24 })
  if (change === 'transfer') {
    movePtyToWindow(id, popout.asDelivery())
  } else if (change === 'reload') {
    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  } else {
    ptyIncarnationById.set(id, 'B')
  }
  await expect(restart).rejects.toThrow('terminal_pane_owner_changed')
  expect(kills).toEqual([])
})

it('delivers a synchronous provider exit once through retirement before publication', async () => {
  const { main, ipc, provider, listeners, exits, controller } = await attach()
  ptyIncarnationById.set(id, 'A')
  provider.shutdown = async () => {
    for (const emit of listeners) {
      emit({ id, code: 23, incarnationId: 'A' })
      emit({ id, code: 23, incarnationId: 'A' })
    }
  }
  controller.kill(id)
  await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
  expect(exits).toEqual([23])
  expect(main.webContents.sentOn('pty:exit')).toEqual([
    { id, code: 23, hostId: 'local', incarnationId: 'A' }
  ])
})

it('keeps the successor bound when a synthetic exit awaits publication', async () => {
  const { main, popout, ipc, controller, firstExit } = await attach()
  ptyIncarnationById.set(id, 'A')
  controller.kill(id)
  expect(await firstExit).toBe(-1)
  ptyIncarnationById.set(id, 'B')
  setAdoptedPtyOwnership(id)
  movePtyToWindow(id, popout.asDelivery())
  await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
  expect(resolvePtyHolderWindow(id)).toBe(popout)
  expect(popout.webContents.sentOn('pty:exit')).toEqual([])
})

it.each(['import', 'startup'])('routes a restored close to the daemon after %s', async (phase) => {
  const gate = Promise.withResolvers<void>()
  const { main, ipc, kills } = await attach({ awaitLocalPtyProviderStartup: () => gate.promise })
  ptyOwnership.delete(id)
  setLocalPtyProvider(new LocalPtyProvider())
  const daemon = createFakeProvider()
  daemon.provider.listProcesses = async () => [{ id, incarnationId: 'A', title: '', cwd: '' }]
  const close = ipc.invokeFrom(main.webContents, 'pty:kill', { id })
  if (phase === 'startup') {
    await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
  }
  setLocalPtyProvider(daemon.provider, 'startup')
  rebindLocalProviderListeners()
  gate.resolve()
  await close
  expect(kills).toEqual([])
  expect(daemon.kills).toEqual([id])
})

it('rejects an unverified close when the restored ID changes during handoff', async () => {
  const gate = Promise.withResolvers<void>()
  const { main, ipc, kills } = await attach({ awaitLocalPtyProviderStartup: () => gate.promise })
  ptyOwnership.delete(id)
  ptyIncarnationById.set(id, 'A')
  const close = ipc.invokeFrom(main.webContents, 'pty:kill', { id })
  ptyIncarnationById.set(id, 'B')
  gate.resolve()
  await expect(close).rejects.toThrow('terminal_pane_owner_changed')
  expect(kills).toEqual([])
})

it('refuses deferred controls after an unrelated provider swap without a cached incarnation', async () => {
  const { controller } = await attach()
  ptyOwnership.delete(id)
  const replacement = createFakeProvider()
  const effects: string[] = []
  replacement.provider.clearBuffer = replacement.provider.resetInputModes = async () => {
    effects.push('control')
  }
  replacement.provider.listProcesses = async () => []
  const pending = Promise.all([
    controller.clearBuffer!(id),
    controller.resetInputModes!(id),
    controller.stopAndWait!(id)
  ])
  setLocalPtyProvider(replacement.provider)
  rebindLocalProviderListeners()
  expect(await pending).toEqual([undefined, undefined, false])
  expect([...effects, ...replacement.kills]).toEqual([])
})

it.each(['absent', 'acknowledged'])(
  'prefers a cold genuine exit over %s shutdown',
  async (phase) => {
    const { main, ipc, controller, provider, listeners, exits } = await attach()
    ptyIncarnationById.set(id, 'A')
    const done = Promise.withResolvers<void>()
    provider.shutdown = () => done.promise
    const emit = () => {
      for (const listener of listeners) {
        listener({ id, code: 23, incarnationId: 'A' })
      }
    }
    controller.kill(id)
    if (phase === 'absent') {
      emit()
      done.reject(new Error('Session not found'))
    } else {
      done.resolve()
      queueMicrotask(emit)
    }
    await new Promise((resolve) => setImmediate(resolve))
    await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
    expect(exits).toEqual([23])
    expect(main.webContents.sentOn('pty:exit')).toEqual([
      { id, code: 23, incarnationId: 'A', hostId: 'local' }
    ])
  }
)

it('replays the synthetic exit with its duplicate marker after an import failure', async () => {
  const { main, ipc, controller, firstExit, exits } = await attach()
  ptyIncarnationById.set(id, 'A')
  const reported = Promise.withResolvers<void>()
  const log = vi.spyOn(console, 'error').mockImplementation(() => reported.resolve())
  vi.doMock('./register-handlers', () => {
    throw new Error('missing chunk')
  })
  try {
    controller.kill(id)
    expect(await firstExit).toBe(-1)
    await reported.promise
  } finally {
    vi.doUnmock('./register-handlers')
    log.mockRestore()
  }
  await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
  expect(exits).toEqual([-1])
  expect(main.webContents.sentOn('pty:exit')).toEqual([
    { id, code: -1, incarnationId: 'A', hostId: 'local' }
  ])
})
