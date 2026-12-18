import { afterEach, expect, it } from 'vitest'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { Store } from '../../persistence/loading-store/store'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { registerPty, registeredPty, unregisterPty } from '../../memory/pty-registry'
import { createFakeProvider } from './delivery/pty-window-holder-test-harness'
import { attach, cleanup, id } from './lazy-pty-test-harness'
import { rebindLocalProviderListeners } from './provider/listener-lifecycle'
import { ptyIncarnationById, ptyOwnership } from './provider/ownership-state'
import { setLocalPtyProvider } from './provider/registry'

afterEach(() => {
  unregisterPty(id)
  cleanup()
})

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const row = (incarnationId: string) => ({ id, incarnationId, cwd: '', title: '' })

it('retires an unbound stop when the PTY exits during lazy activation', async () => {
  const { controller, provider, listeners, kills, firstExit } = await attach()
  ptyOwnership.delete(id)
  const pending = controller.stopAndWait!(id)
  for (const emit of listeners) {
    emit({ id, incarnationId: 'A', code: 23 })
  }
  provider.listProcesses = async () => [row('B')]
  expect(await pending).toBe(false)
  expect(await firstExit).toBe(23)
  expect(kills).toEqual([])
})

it('keeps the in-flight settlement but refuses queued input after inventory changes owner', async () => {
  const { controller, main, ipc, provider, writes } = await attach()
  await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
  let incarnationId = 'A'
  provider.getPtyRoute = () => ({ provider, incarnationId })
  const settlement = Promise.withResolvers<{ outcome: 'accepted' }>()
  provider.writeWithSettlement = () => settlement.promise
  const first = controller.writeWithSettlement!(id, 'first', 'driving')
  const queued = controller.write(id, 'later', 'driving')
  incarnationId = 'B'
  settlement.resolve({ outcome: 'accepted' })
  expect(await first).toEqual({ outcome: 'accepted' })
  expect(await queued).toBe(false)
  expect(writes).toEqual([])
})

it.each(['saved', 'cached'])(
  'rejects a startup successor with %s process identity',
  async (source) => {
    const leaf = '11111111-1111-4111-8111-111111111111'
    let saved = 'A'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the persisted pane binding is read.
    const store = {
      getWorkspaceSession: () => ({
        tabsByWorktree: { w: [{ id: 'tab' }] },
        terminalLayoutsByTabId: { tab: { ptyIdsByLeafId: { [leaf]: id } } },
        terminalPtyIncarnationsByPaneKey: { [makePaneKey('tab', leaf)]: saved }
      })
    } as unknown as Store
    const gate = Promise.withResolvers<void>()
    const { controller, main, stops } = await attach(
      { awaitLocalPtyProviderStartup: () => gate.promise },
      source === 'saved' ? store : undefined
    )
    ptyOwnership.delete(id)
    if (source === 'cached') {
      ptyIncarnationById.set(id, 'A')
    }
    setLocalPtyProvider(new LocalPtyProvider())
    const { provider, kills } = createFakeProvider()
    provider.listProcesses = async () => [row('B')]
    const changes: string[] = []
    provider.clearBuffer = provider.resetInputModes = async () => {
      changes.push('changed')
    }
    controller.kill(id)
    const stop = controller.stopAndWait!(id)
    const updates = [controller.clearBuffer!(id), controller.resetInputModes!(id)]
    saved = 'B'
    setLocalPtyProvider(provider, 'startup')
    rebindLocalProviderListeners()
    gate.resolve()
    expect(await stop).toBe(false)
    await Promise.all(updates)
    await tick()
    expect(stops.has(id)).toBe(false)
    expect([...kills, ...changes]).toEqual([])
    expect(main.webContents.sentOn('pty:clearBuffer:request')).toEqual([])
    expect(main.webContents.sentOn('pty:resetInputModes:request')).toEqual([])
  }
)

it.each(['kill', 'absent', 'stopAndWait', 'renderer', 'cold'])(
  'publishes only the physical exit when restored shutdown settles first via %s',
  async (path) => {
    const { main, ipc, controller, provider, listeners, exits } = await attach()
    ptyOwnership.delete(id)
    const warm = () => ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<void>()
    provider.listProcesses = async () => [row('A')]
    provider.shutdown = (_, opts) => {
      expect(opts.expectedIncarnationId).toBe('A')
      started.resolve()
      return reply.promise
    }
    await (path === 'cold' ? ipc.invokeFrom(main.webContents, 'pty:listSessions') : warm())
    registerPty({ ptyId: id, sessionId: id, worktreeId: null, paneKey: null, pid: 340 })
    const result =
      path === 'renderer'
        ? ipc.invokeFrom(main.webContents, 'pty:kill', { id })
        : path === 'stopAndWait'
          ? controller.stopAndWait!(id)
          : controller.kill(id)
    await started.promise
    provider.listProcesses = async () => []
    if (path === 'absent') {
      reply.reject(new Error('Session not found'))
    } else {
      reply.resolve()
    }
    queueMicrotask(() => {
      for (const emit of listeners) {
        emit({ id, incarnationId: 'A', code: 23 })
      }
    })
    await result
    await tick()
    await warm()
    expect(registeredPty(id)).toBeUndefined()
    expect(exits).toEqual([23])
    expect(main.webContents.sentOn('pty:exit')).toEqual([
      { id, hostId: 'local', incarnationId: 'A', code: 23 }
    ])
  }
)

it.each([true, false])(
  'releases invalidated stop intent without clearing a later stop (%s)',
  async (again) => {
    const { provider, main, ipc, controller, stops, kills } = await attach()
    ptyOwnership.delete(id)
    const pending = Promise.withResolvers<ReturnType<typeof row>[]>()
    provider.listProcesses = () => pending.promise
    controller.kill(id)
    provider.listProcesses = async () => [row('A')]
    await ipc.invokeFrom(main.webContents, 'pty:listSessions')
    const next = Promise.withResolvers<ReturnType<typeof row>[]>()
    if (again) {
      provider.listProcesses = () => next.promise
      controller.kill(id)
    }
    pending.resolve([row('A')])
    await tick()
    expect(kills).toEqual([])
    expect(stops.has(id)).toBe(again)
    next.resolve([])
    await tick()
    expect(stops.has(id)).toBe(false)
  }
)
