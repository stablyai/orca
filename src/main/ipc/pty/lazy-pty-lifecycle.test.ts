import { afterEach, expect, it } from 'vitest'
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
  const daemon = createFakeProvider()
  const close = ipc.invokeFrom(main.webContents, 'pty:kill', { id })
  if (phase === 'startup') {
    await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
  }
  setLocalPtyProvider(daemon.provider)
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
