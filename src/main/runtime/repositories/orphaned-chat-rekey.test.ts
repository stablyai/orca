import { describe, expect, it } from 'vitest'
import { planOrphanedChatRekeys } from './orphaned-chat-rekey'
import type { RemovedProjectTombstone } from './removed-project-ledger'

const OLD = '382f7d9d-4836-4375-9a02-529501637cc7'
const NEW = '7319a84d-f391-4530-b66d-b3ca61acfbb6'
const INSTANCE = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

const tombstone = (over: Partial<RemovedProjectTombstone> = {}): RemovedProjectTombstone => ({
  repoId: OLD,
  path: '/work/app',
  kind: 'git',
  executionHostId: 'local',
  identity: '1:10:1700',
  ...over
})
const chat = (workspaceId: string, executionHostId = 'local') => ({
  location: { executionHostId, workspaceId }
})
const gitRepo = { id: NEW, path: '/work/app', kind: 'git' as const }

describe('planOrphanedChatRekeys', () => {
  it("moves each of this host's removed workspace ids once to the NEW repo id", () => {
    expect(
      planOrphanedChatRekeys(
        [
          chat(`${OLD}::/work/app`),
          chat(`${OLD}::/work/app`),
          chat(`${OLD}::/work/app`, 'ssh:box'),
          chat(`${OLD}-other::/work/app`)
        ],
        [tombstone()],
        gitRepo,
        '1:10:1700'
      )
    ).toEqual([[`${OLD}::/work/app`, `${NEW}::/work/app`]])
  })

  it('a different identity at the same path (other repository, reused inode, unreadable) inherits nothing', () => {
    for (const identity of ['1:20:1700', '1:10:1800', null]) {
      expect(
        planOrphanedChatRekeys([chat(`${OLD}::/work/app`)], [tombstone()], gitRepo, identity)
      ).toEqual([])
    }
  })

  it('folder-instance chats and other path spellings land on the new root workspace id', () => {
    const folder = { id: NEW, path: String.raw`d:\projects\demo`, kind: 'folder' as const }
    const removed = tombstone({ path: 'D:/projects/demo', kind: 'folder', identity: '1:7' })
    const moves = planOrphanedChatRekeys(
      [chat(`${OLD}::D:/projects/demo`), chat(`${OLD}::D:/projects/demo::workspace:${INSTANCE}`)],
      [removed],
      folder,
      '1:7'
    )
    expect(moves.map(([, toId]) => toId)).toEqual([
      `${NEW}::d:\\projects\\demo`,
      `${NEW}::d:\\projects\\demo`
    ])
  })

  it('keeps the path of chats in other worktrees of the same git repository', () => {
    const moves = planOrphanedChatRekeys(
      [chat(`${OLD}::/work/app-feature`), chat(`${OLD}::/work/other::workspace:${INSTANCE}`)],
      [tombstone()],
      gitRepo,
      '1:10:1700'
    )
    expect(moves).toEqual([[`${OLD}::/work/app-feature`, `${NEW}::/work/app-feature`]])
  })

  it('a renamed folder: chats at the removed root path move to the new root id (#79529)', () => {
    const renamed = tombstone({ path: '/work/old-name' })
    const moves = planOrphanedChatRekeys(
      [chat(`${OLD}::/work/old-name`), chat(`${OLD}::/work/old-name::workspace:${INSTANCE}`)],
      [renamed],
      { id: NEW, path: '/work/new-name', kind: 'git' as const },
      '1:10:1700'
    )
    expect(moves).toEqual([
      [`${OLD}::/work/old-name`, `${NEW}::/work/new-name`],
      [`${OLD}::/work/old-name::workspace:${INSTANCE}`, `${NEW}::/work/new-name`]
    ])
  })

  it('a renamed folder: worktree chats keep their own path; a different identity inherits nothing', () => {
    const renamed = tombstone({ path: '/work/old-name' })
    const repo = { id: NEW, path: '/work/new-name', kind: 'git' as const }
    expect(
      planOrphanedChatRekeys([chat(`${OLD}::/work/old-name-feature`)], [renamed], repo, '1:10:1700')
    ).toEqual([[`${OLD}::/work/old-name-feature`, `${NEW}::/work/old-name-feature`]])
    expect(
      planOrphanedChatRekeys([chat(`${OLD}::/work/old-name`)], [renamed], repo, '9:9:9')
    ).toEqual([])
  })
})
