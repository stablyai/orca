import { expect, it } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import SyncDatabase from '../sqlite/sync-database'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'
import { retitleBotGroupThread } from './bot-group-thread-ai-title'
import { renameBotGroupThread } from './bot-group-thread-rename'

const SEED = 'lets pickup https://github.com/stablyai/orca/issues/1'

it('keeps an owner rename made while a generated thread title is pending, even to the seed', async () => {
  const store = new BotGroupStore(new SyncDatabase(':memory:'))
  const thread = (id: string) => ({ id, createdAt: 0, members: [], title: SEED })
  const group: BotGroup = {
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [],
    threads: [thread('renamed'), thread('untouched')],
    replyMode: { kind: 'all' }
  }
  store.put(group)
  const groups = {
    store,
    queues: new Map(),
    changed: () => {},
    named: (saved: BotGroup) => saved
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retitling and renaming read only the store, queues, runs and notices.
  const runtime = groups as unknown as BotGroupRuntime
  const answers: ((title: string) => void)[] = []
  const generate = () => new Promise<string | null>((resolve) => answers.push(resolve))
  const title = (id: string) => store.get('room-1').threads?.find((t) => t.id === id)?.title

  const renamed = retitleBotGroupThread(runtime, 'room-1', 'renamed', SEED, SEED, generate)
  const untouched = retitleBotGroupThread(runtime, 'room-1', 'untouched', SEED, SEED, generate)
  await renameBotGroupThread(runtime, { groupId: 'room-1', threadId: 'renamed', title: SEED })
  answers.forEach((answer) => answer('Pick up Orca issue'))
  await Promise.all([renamed, untouched])

  expect(title('renamed')).toBe(SEED)
  expect(title('untouched')).toBe('Pick up Orca issue')
  expect(store.get('room-1').revision).toBe(1)
})
