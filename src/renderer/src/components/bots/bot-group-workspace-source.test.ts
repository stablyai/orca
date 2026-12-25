import { it, expect, vi } from 'vitest'
import {
  localGroupWorkspaceSource as source,
  useGroupWorkspaceSource as renderSource
} from './bot-group-workspace-source'
import { confirmed } from './bot-group-workspace-options'
const call = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: call }))
it('uses owner RPC for an empty group, changes, readback, conflict and clearing without crossing groups', async () => {
  const a = { hostId: 'local' as const, id: 'A' },
    b = { ...a, id: 'B' }
  const target = { hostId: 'service', id: 'folder-id' }
  const other = { ...target, id: 'second' }
  const folders = [{ ...target, name: 'Atlas', device: 'Example', path: '/West/Atlas' }]
  const start = { revision: 0, target: null, folders }
  call.mockResolvedValueOnce(start)
  expect(await source.available?.(a)).toBe(true)
  call
    .mockResolvedValueOnce({ revision: 1 })
    .mockResolvedValueOnce({ ...start, revision: 1, target })
  const revision = await source.save(a, target, 0)
  expect(call).toHaveBeenLastCalledWith(a, 'bots.groups.workspace.save', {
    groupId: a.id,
    target,
    expected: 0
  })
  expect(confirmed(await source.read(a), target, 0, revision)).toBe(true)
  call.mockResolvedValueOnce({ conflict: true })
  await expect(source.save(a, other, 0)).rejects.toThrow('conflict')
  const delayed = Promise.withResolvers<typeof start>()
  call
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ ...start, revision: 3, target: other })
  const late = source.read(a)
  expect((await source.read(b)).target).toEqual(other)
  expect(call).toHaveBeenLastCalledWith(b, 'bots.groups.workspace.read', { groupId: b.id })
  delayed.resolve(start)
  expect((await late).target).toBeNull()
  call.mockResolvedValueOnce({ revision: 4 })
  expect(await source.save(b, null, 3)).toBe(4)
  call.mockResolvedValueOnce({ ...start, folders: [] })
  expect(await source.available?.(b)).toBe(false)
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
const hooks = vi.hoisted(() => ({ state: undefined as unknown, effect: () => () => {} }))
vi.mock('react', () => ({
  useState: () => [
    hooks.state,
    (value: unknown) => {
      hooks.state = value
    }
  ],
  useEffect: (effect: typeof hooks.effect) => {
    hooks.effect = effect
  }
}))
it('exposes a confirmed local source only for its current group and drops late results', async () => {
  const a = { id: 'A', hostId: 'local' as const }
  const b = { ...a, id: 'B' }
  const ready = Promise.withResolvers<boolean>()
  const local = {
    ...source,
    available: vi.fn().mockResolvedValueOnce(true).mockReturnValueOnce(ready.promise)
  }
  expect(renderSource(a, local)).toBeUndefined()
  const leave = hooks.effect()
  await Promise.resolve()
  expect(renderSource(a, local)).toBe(local)
  leave()
  expect(renderSource(b, local)).toBeUndefined()
  const cancel = hooks.effect()
  cancel()
  ready.resolve(true)
  await ready.promise
  expect(renderSource(b, local)).toBeUndefined()
  expect(renderSource(a, undefined)).toBeUndefined()
})

it('does not treat an unconfirmed restriction as a successful save', async () => {
  const group = { hostId: 'local' as const, id: 'A' }
  const target = { hostId: 'h', id: 'folder' }
  call.mockReset()
  call
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({ revision: 3, target, readOnlySeats: ['a'], pendingStop: true })
  await expect(source.save(group, target, 2, ['a'])).rejects.toThrow()
  expect(call).toHaveBeenCalledTimes(2)
})
