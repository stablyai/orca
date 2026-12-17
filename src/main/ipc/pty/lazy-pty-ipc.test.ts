import { afterEach, expect, it } from 'vitest'
import { movePtyToWindow } from './delivery/pty-window-holder'
import { driveWrite, type FakeWindow } from './delivery/pty-window-holder-test-harness'
import { RuntimeTerminalWriter } from '../../runtime/terminal/input/runtime-terminal-writer'
import { activeRendererPtys, visibleRendererPtys } from './delivery/visibility-state'
import { shouldDropHiddenRendererPtyData } from './delivery/pty-hidden-delivery-gate'
import {
  ptyIncarnationById,
  ptyOwnership,
  setAdoptedPtyOwnership
} from './provider/ownership-state'
import { deferProviderEvents } from './provider/deferred-events'
import { createPtyProviderListeners, installPtyIpc } from './register-handlers'
import { attach, cleanup, id } from './lazy-pty-test-harness'

afterEach(cleanup)

it('orders input from both sides of a move by the holder at receipt, including runtime input', async () => {
  const { main, popout, ipc, write, controller, writes } = await attach()
  const held: boolean[] = []
  const first = write(main, 'a')
  const unauthorized = write(popout, 'unauthorized')
  ipc.emitFrom(main.webContents, 'pty:write', driveWrite(id, 'b'))
  movePtyToWindow(id, popout.asDelivery(), {
    heldInput: [{ data: 'c', inputKind: 'driving', onSettled: (ok) => held.push(ok) }]
  })
  const submitted = controller.write(id, '\r', 'driving')
  const last = write(popout, 'd')
  expect(await Promise.all([first, unauthorized, last])).toEqual([true, false, true])
  expect(await submitted).toBe(true)
  expect(held).toEqual([true])
  expect(writes.map((entry) => entry.data)).toEqual(['a', 'b', 'c', '\r', 'd'])
})

it('refuses all queued input when a different shell takes over the same ID', async () => {
  const { main, popout, write, controller, writes } = await attach()
  const held: boolean[] = []
  ptyIncarnationById.set(id, 'first')
  const originalWrite = write(main, 'a')
  movePtyToWindow(id, popout.asDelivery(), {
    heldInput: [{ data: 'b', inputKind: 'launch', onSettled: (ok) => held.push(ok) }]
  })
  const settled = controller.writeWithSettlement!(id, 'c', 'driving')
  ptyIncarnationById.set(id, 'replacement')
  expect(await originalWrite).toBe(false)
  expect(await settled).toEqual({ outcome: 'refused', reason: 'provider_unavailable' })
  expect(held).toEqual([false])
  expect(writes).toEqual([])
})

it('keeps an asynchronous provider settlement ahead of subsequent writes across publication', async () => {
  const { main, write, controller, writes, provider } = await attach()
  const result = Promise.withResolvers<{ outcome: 'accepted' }>()
  const started = Promise.withResolvers<void>()
  provider.writeWithSettlement = () => {
    started.resolve()
    return result.promise
  }
  const settled = controller.writeWithSettlement!(id, 'first', 'driving')
  await started.promise
  const second = write(main, 'second')
  expect(writes).toEqual([])
  result.resolve({ outcome: 'accepted' })
  expect(await settled).toEqual({ outcome: 'accepted' })
  expect(await second).toBe(true)
  expect(writes).toEqual([{ id, data: 'second' }])
})

it.each(['transfer', 'replacement'])('refuses stale control on %s', async (change) => {
  const { main, popout, ipc, kills, resizes, provider } = await attach()
  const signals: string[] = []
  provider.sendSignal = async (_, signal) => {
    signals.push(signal)
  }
  ptyIncarnationById.set(id, 'first')
  const control = (window: FakeWindow) => {
    ipc.emitFrom(window.webContents, 'pty:signal', { id, signal: 'SIGINT' })
    return ipc.invokeFrom(window.webContents, 'pty:kill', { id })
  }
  ipc.emitFrom(popout.webContents, 'pty:resize', { id, cols: 42, rows: 10 })
  if (change === 'transfer') {
    const nonholder = control(popout)
    const outgoing = control(main)
    movePtyToWindow(id, popout.asDelivery())
    await Promise.all([nonholder, outgoing])
  } else {
    const original = control(main)
    ptyIncarnationById.set(id, 'second')
    await original
  }
  expect({ signals, kills, resizes }).toEqual({ signals: [], kills: [], resizes: [] })
})

it('reads geometry in receive order across renderer and runtime resizes', async () => {
  const { main, controller, ipc } = await attach()
  ipc.emitFrom(main.webContents, 'pty:resize', { id, cols: 90, rows: 30 })
  const reading = ipc.invokeFrom(main.webContents, 'pty:getSize', { id })
  expect(controller.getSize?.(id)).toEqual({ cols: 90, rows: 30 })
  controller.resize?.(id, 135, 42)
  expect(await reading).toEqual({ cols: 90, rows: 30 })
  await ipc.invokeFrom(main.webContents, 'pty:getRendererDeliveryDebugSnapshot')
  expect(controller.getSize?.(id)).toEqual({ cols: 135, rows: 42 })
})

it('discards the outgoing document’s deferred visibility claims on reload', async () => {
  const { main, ipc } = await attach()
  const sender = main.webContents
  ipc.emitFrom(sender, 'pty:rendererDispatcherReady')
  ipc.emitFrom(sender, 'pty:setHiddenRendererPty', { id, hidden: true })
  ipc.emitFrom(sender, 'pty:setActiveRendererPty', { id, active: true })
  sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  sender.emit('did-finish-load')
  expect(await ipc.invokeFrom(sender, 'pty:getRendererDeliveryDebugSnapshot')).toMatchObject({
    rendererPtyDispatcherReady: false
  })
  ipc.emitFrom(sender, 'pty:rendererDispatcherReady')
  ipc.emitFrom(sender, 'pty:setRendererPtyVisible', { id, visible: true })
  expect(visibleRendererPtys.has(id)).toBe(true)
  expect(activeRendererPtys.has(id)).toBe(false)
  expect(shouldDropHiddenRendererPtyData(id, undefined)).toBe(false)
})

it('releases credit at move commit and preserves the new holder’s marks after settlement', async () => {
  const { main, popout, ipc, controller, provider, write } = await attach()
  await write(main, 'warm')
  const session = installPtyIpc()
  ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
  session.sendPtyDataToRenderer(id, { id, data: 'old-window' })
  expect(session.rendererInFlightTotalChars).toBe(10)
  const blocked = Promise.withResolvers<{ outcome: 'accepted' }>()
  provider.writeWithSettlement = () => blocked.promise
  const pending = controller.writeWithSettlement!(id, 'waiting', 'driving')
  movePtyToWindow(id, popout.asDelivery())
  expect(session.rendererInFlightTotalChars).toBe(0)
  ipc.emitFrom(popout.webContents, 'pty:setRendererPtyVisible', { id, visible: true })
  ipc.emitFrom(popout.webContents, 'pty:setActiveRendererPty', { id, active: true })
  blocked.resolve({ outcome: 'accepted' })
  await pending
  expect(visibleRendererPtys.has(id) && activeRendererPtys.has(id)).toBe(true)
})

it('never submits a draft or records success after queued text is refused', async () => {
  const { main, provider, controller, write } = await attach()
  const entered: string[] = []
  provider.write = (_, data) => {
    if (data === '\r') {
      entered.push(data)
    }
    return data !== 'command'
  }
  const writer = new RuntimeTerminalWriter(controller.write)
  let accepted = 0
  const send = () =>
    writer.writeAction(id, { text: 'command', enter: true }, 'command\r', {
      inputKind: 'driving',
      afterWrite: () => {
        accepted++
      }
    })
  await expect(send()).rejects.toThrow('terminal_not_writable')
  const paste = write(main, 'x'.repeat(128 * 1024))
  await expect(send()).rejects.toThrow('terminal_not_writable')
  expect(await paste).toBe(true)
  expect({ entered, accepted }).toEqual({ entered: [], accepted: 0 })
})

it('recovers missed output and exactly one exit across a failed import', async () => {
  const { main, ipc } = await attach()
  ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
  ptyOwnership.delete(id)
  ptyIncarnationById.set(id, 'same')
  const failed = Promise.reject<never>(new Error('missing chunk'))
  const events = deferProviderEvents(
    () => failed,
    (error) => {
      throw error
    }
  )
  events.listeners.data({ id, data: 'lost' })
  events.listeners.exit({ id, code: 23, incarnationId: 'same' })
  await failed.catch(() => {})
  setAdoptedPtyOwnership(id)
  await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
  const live = createPtyProviderListeners(installPtyIpc())
  events.replay(live)
  events.replay(live)
  expect(ptyOwnership.has(id)).toBe(false)
  expect(main.webContents.sentOn('pty:modelRestoreNeeded')).toHaveLength(1)
  expect(main.webContents.sentOn('pty:exit')).toEqual([
    { id, code: 23, incarnationId: 'same', hostId: 'local' }
  ])
})

it('checks prompt identity at dispatch without repeating an approval reservation', async () => {
  const { controller, provider, writes } = await attach()
  const blocked = Promise.withResolvers<{ outcome: 'accepted' }>()
  provider.writeWithSettlement = () => blocked.promise
  const pending = controller.writeWithSettlement!(id, 'prior', 'driving')
  const queued = Promise.withResolvers<void>()
  let open = true
  let reservations = 0
  const writer = new RuntimeTerminalWriter((...args) => {
    const result = controller.write(...args)
    queued.resolve()
    return result
  })
  const send = writer.writeChunks(id, '1', {
    inputKind: 'orchestration',
    reserveWrite: () => {
      reservations++
    },
    canDispatch: () => open
  })
  await queued.promise
  open = false
  blocked.resolve({ outcome: 'accepted' })
  await pending
  await expect(send).rejects.toThrow('terminal_not_writable')
  expect(reservations).toBe(1)
  expect(writes).toEqual([])
})
