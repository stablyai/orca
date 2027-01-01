import { expect, it } from 'vitest'
import type { PluginHostCallOutcome } from '#shared/plugins/frames/plugin-protocol'
import {
  noteWorkspaceContextReads,
  PluginWorkspaceChangeFilter
} from './plugin-workspace-change-filter'

const contextA = { context: { branch: 'main', displayName: 'a', terminals: [] } }
const contextB = { context: { branch: 'main', displayName: 'b', terminals: [] } }
const contextC = { context: { branch: 'main', displayName: 'c', terminals: [] } }

it('sends a subscriber its first context after a visible change, then only a different one', () => {
  const filter = new PluginWorkspaceChangeFilter()

  expect(filter.admit('panel', contextA, contextB)).toBe(true)
  expect(filter.admit('panel', contextA)).toBe(false)
  expect(filter.admit('panel', contextB)).toBe(true)
  expect(filter.admit('panel', contextA)).toBe(true)
})

it('keeps a separate record for each subscriber', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('panel-1', contextA)

  // After a visible change from B, only the panel that holds A already is skipped.
  expect(filter.admit('panel-2', contextA, contextB)).toBe(true)
  expect(filter.admit('panel-1', contextA, contextB)).toBe(false)
})

it('treats the same context with its keys in another order as unchanged', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('panel', { context: { branch: 'main', displayName: 'a', terminals: [] } })

  expect(
    filter.admit('panel', { context: { terminals: [], displayName: 'a', branch: 'main' } })
  ).toBe(false)
})

it('counts a replay as sent, so the next unchanged context is not sent again', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('panel', contextA)
  filter.sent('panel', contextB)

  expect(filter.admit('panel', contextB)).toBe(false)
  expect(filter.admit('panel', contextA)).toBe(true)
})

it('sends a context that any handler may not hold after a read of its own', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('worker', contextA)
  // A new handler started from B; the older one still holds A.
  filter.read('worker', contextB)

  expect(filter.admit('worker', contextA)).toBe(true)
  // Both handlers hold A now.
  expect(filter.admit('worker', contextA)).toBe(false)
})

it('sends nothing new when a read matches what the subscriber already holds', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('worker', contextA)
  filter.read('worker', contextA)

  expect(filter.admit('worker', contextA)).toBe(false)
})

it('treats a subscriber it forgot as one it told nothing', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('panel', contextA)
  filter.forget('panel')

  expect(filter.admit('panel', contextA, contextA)).toBe(false)
  expect(filter.admit('panel', contextA, contextB)).toBe(true)
})

it('notes each workspace context a worker reads, and nothing else', async () => {
  const filter = new PluginWorkspaceChangeFilter()
  const answers: Record<string, PluginHostCallOutcome> = {
    'workspace.readContext': { ok: true, value: contextB.context },
    'agents.list': { ok: true, value: { agents: [] } }
  }
  const call = noteWorkspaceContextReads(
    async (_pluginKey: string, method: string, _params: unknown) =>
      answers[method] ?? { ok: false, code: 'unknown_method', error: method },
    filter
  )
  filter.sent('acme.plugin', contextA)

  await call('acme.plugin', 'agents.list', undefined)
  expect(filter.admit('acme.plugin', contextA)).toBe(false)

  await expect(call('acme.plugin', 'workspace.readContext', undefined)).resolves.toEqual({
    ok: true,
    value: contextB.context
  })
  expect(filter.admit('acme.plugin', contextA)).toBe(true)
})

it('notes nothing for a read that failed', async () => {
  const filter = new PluginWorkspaceChangeFilter()
  const call = noteWorkspaceContextReads(
    async (): Promise<PluginHostCallOutcome> => ({
      ok: false,
      code: 'capability_denied',
      error: 'no workspace:read'
    }),
    filter
  )
  filter.sent('acme.plugin', contextA)

  await call('acme.plugin', 'workspace.readContext')

  expect(filter.admit('acme.plugin', contextA)).toBe(false)
})

it('does not wake a subscriber it never told anything when its view did not change', () => {
  const filter = new PluginWorkspaceChangeFilter()

  expect(filter.admit('worker', contextA, contextA)).toBe(false)
  expect(filter.admit('worker', contextB, contextA)).toBe(true)
})

it('wakes no subscriber it told nothing on a check with no previous read', () => {
  const filter = new PluginWorkspaceChangeFilter()

  expect(filter.admit('worker', contextA)).toBe(false)
})

it('compares a subscriber it told something with what it holds, not with the previous read', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('panel', contextB)

  // The previous read was A, but this panel holds B.
  expect(filter.admit('panel', contextA, contextA)).toBe(true)
})

it('keeps one record however many different contexts a subscriber reads', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('worker', contextA)
  for (let index = 0; index < 50; index++) {
    filter.read('worker', { context: { ...contextA.context, displayName: `read-${index}` } })
  }

  // The handlers may hold any of them, so the next context is sent, then compared as usual.
  expect(filter.admit('worker', contextA)).toBe(true)
  expect(filter.admit('worker', contextA)).toBe(false)
})

it('takes the first read of a subscriber it told nothing as what it holds', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.read('worker', contextA)

  expect(filter.admit('worker', contextA)).toBe(false)
  expect(filter.admit('worker', contextB)).toBe(true)
})

it('puts back what a subscriber held when a send to it fails', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('worker', contextA)
  expect(filter.admit('worker', contextB, contextA)).toBe(true)
  filter.undelivered('worker', filter.latestSend('worker')!)

  // The watcher reads B again: the worker still holds A, so it must hear B.
  expect(filter.admit('worker', contextB, contextB)).toBe(true)
})

it('keeps a newer record when an older send fails', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('worker', contextA)
  filter.admit('worker', contextB, contextA)
  const sendOfB = filter.latestSend('worker')!
  filter.admit('worker', contextC, contextB)
  filter.undelivered('worker', sendOfB)

  expect(filter.admit('worker', contextC, contextC)).toBe(false)
})

it('keeps the record of a newer send of the same context when an older send of it fails', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('worker', contextA)
  filter.admit('worker', contextB, contextA)
  const olderSendOfB = filter.latestSend('worker')!
  // C, then B again, arrive while the older send of B is still pending.
  filter.admit('worker', contextC, contextB)
  filter.admit('worker', contextB, contextC)
  filter.undelivered('worker', olderSendOfB)

  // The worker holds B from the newer send, so a switch to C must reach it.
  expect(filter.admit('worker', contextC, contextB)).toBe(true)
  expect(filter.admit('worker', contextB, contextC)).toBe(true)
})

it('holds nothing for a subscriber that failed its first send', () => {
  const filter = new PluginWorkspaceChangeFilter()
  expect(filter.admit('worker', contextA, contextB)).toBe(true)
  filter.undelivered('worker', filter.latestSend('worker')!)

  // Like a worker that never ran: only a visible change wakes it.
  expect(filter.admit('worker', contextA, contextA)).toBe(false)
  expect(filter.admit('worker', contextB, contextA)).toBe(true)
})

it('remembers a read of a context whose send then fails, so the old context is sent again', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('worker', contextA)
  expect(filter.admit('worker', contextB, contextA)).toBe(true)
  // A new handler starts from its own read of B while the send of B is on its way.
  filter.read('worker', contextB)
  filter.undelivered('worker', filter.latestSend('worker')!)

  // That handler holds B and the others hold A, so a switch back to A must reach them all.
  expect(filter.admit('worker', contextA, contextB)).toBe(true)
})

it('puts back no context whose own send also failed', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('worker', contextA)
  filter.admit('worker', contextB, contextA)
  const sendOfB = filter.latestSend('worker')!
  filter.admit('worker', contextC, contextB)
  filter.undelivered('worker', sendOfB)
  filter.undelivered('worker', filter.latestSend('worker')!)

  // B never arrived and the worker still holds A, so a switch to B must reach it.
  expect(filter.admit('worker', contextB, contextC)).toBe(true)
})

it('still counts an older failed send after a newer one failed first', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.sent('worker', contextA)
  filter.admit('worker', contextB, contextA)
  const sendOfB = filter.latestSend('worker')!
  filter.admit('worker', contextC, contextB)
  filter.undelivered('worker', filter.latestSend('worker')!)
  filter.undelivered('worker', sendOfB)

  // Neither B nor C arrived, so B must still reach the worker.
  expect(filter.admit('worker', contextB, contextC)).toBe(true)
})
