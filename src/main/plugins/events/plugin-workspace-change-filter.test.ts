import { expect, it } from 'vitest'
import type { PluginHostCallOutcome } from '#shared/plugins/frames/plugin-protocol'
import {
  noteWorkspaceContextReads,
  PluginWorkspaceChangeFilter
} from './plugin-workspace-change-filter'

const contextA = { context: { branch: 'main', displayName: 'a', terminals: [] } }
const contextB = { context: { branch: 'main', displayName: 'b', terminals: [] } }

it('sends a subscriber its first context, then only a different one', () => {
  const filter = new PluginWorkspaceChangeFilter()

  expect(filter.admit('panel', contextA)).toBe(true)
  expect(filter.admit('panel', contextA)).toBe(false)
  expect(filter.admit('panel', contextB)).toBe(true)
  expect(filter.admit('panel', contextA)).toBe(true)
})

it('keeps a separate record for each subscriber', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.admit('panel-1', contextA)

  expect(filter.admit('panel-2', contextA)).toBe(true)
  expect(filter.admit('panel-1', contextA)).toBe(false)
})

it('treats the same context with its keys in another order as unchanged', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.admit('panel', { context: { branch: 'main', displayName: 'a', terminals: [] } })

  expect(
    filter.admit('panel', { context: { terminals: [], displayName: 'a', branch: 'main' } })
  ).toBe(false)
})

it('counts a replay as sent, so the next unchanged context is not sent again', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.admit('panel', contextA)
  filter.sent('panel', contextB)

  expect(filter.admit('panel', contextB)).toBe(false)
  expect(filter.admit('panel', contextA)).toBe(true)
})

it('sends a context that any handler may not hold after a read of its own', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.admit('worker', contextA)
  // A new handler started from B; the older one still holds A.
  filter.read('worker', contextB)

  expect(filter.admit('worker', contextA)).toBe(true)
  // Both handlers hold A now.
  expect(filter.admit('worker', contextA)).toBe(false)
})

it('sends nothing new when a read matches what the subscriber already holds', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.admit('worker', contextA)
  filter.read('worker', contextA)

  expect(filter.admit('worker', contextA)).toBe(false)
})

it('starts over for a subscriber it forgot', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.admit('panel', contextA)
  filter.forget('panel')

  expect(filter.admit('panel', contextA)).toBe(true)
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
  filter.admit('acme.plugin', contextA)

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
  filter.admit('acme.plugin', contextA)

  await call('acme.plugin', 'workspace.readContext')

  expect(filter.admit('acme.plugin', contextA)).toBe(false)
})

it('does not wake a subscriber it never told anything when its view did not change', () => {
  const filter = new PluginWorkspaceChangeFilter()

  expect(filter.admit('worker', contextA, contextA)).toBe(false)
  expect(filter.admit('worker', contextB, contextA)).toBe(true)
})

it('sends a subscriber with no record its first context when there was no previous read', () => {
  const filter = new PluginWorkspaceChangeFilter()

  expect(filter.admit('worker', contextA)).toBe(true)
})

it('compares a subscriber it told something with what it holds, not with the previous read', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.admit('panel', contextB)

  // The previous read was A, but this panel holds B.
  expect(filter.admit('panel', contextA, contextA)).toBe(true)
})

it('keeps one record however many different contexts a subscriber reads', () => {
  const filter = new PluginWorkspaceChangeFilter()
  filter.admit('worker', contextA)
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
