import { expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { replaceMembership, serializeProjectMoves } from './sidebar-membership'

const repo: Repo = { id: 'api', path: '/api', displayName: 'API', badgeColor: '#000', addedAt: 1 }

it('keeps a newer group move through a stale root rollback and restores an absent rank exactly', () => {
  const original = { repoId: 'api', hostId: 'local', groupId: null } as const
  const ranked = { ...original, order: 7 }
  const restore = replaceMembership(repo, ranked, original)
  expect(restore([ranked])).toStrictEqual([original])
  expect(() => restore([])).toThrow('Project placement changed')
  expect(() => restore([{ ...ranked, order: 8 }])).toThrow('Project placement changed')
  expect(() => restore([{ ...ranked, groupId: 'later', groupHostId: 'runtime:build' }])).toThrow(
    'Project placement changed'
  )
})

it('finishes an earlier native move before committing a later local placement for the same row', async () => {
  const native = Promise.withResolvers<void>()
  const placed = new Map<string, string | null>()
  const move = serializeProjectMoves(async (row, group) => {
    if (group === 'native') {
      await native.promise
    }
    placed.set(row.connectionId ?? 'desktop', group)
    return true
  })
  const first = move(repo, 'native')
  const second = move(repo, 'foreign')
  await move({ ...repo, connectionId: 'ssh' }, 'other')
  expect([...placed]).toEqual([['ssh', 'other']])
  native.resolve()
  await Promise.all([first, second])
  expect(placed.get('desktop')).toBe('foreign')
})
