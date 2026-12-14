import { expect, it, vi } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { setSourceControlActionDefault } from '../../shared/source-control/ai/recipes/source-control-ai-actions'
import { getDefaultSourceControlAiSettings } from '../../shared/source-control/ai/settings/source-control-ai-settings'
import SyncDatabase from '../sqlite/sync-database'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'
import { retitleBotGroupThread } from './bot-group-thread-ai-title'
import { renameBotGroupThread } from './bot-group-thread-rename'

vi.mock(import('../text-generation/commit-message-text-generation'), async (importOriginal) => ({
  ...(await importOriginal()),
  generateConversationNameFromContext: async (_context, params, _target, shouldExecute) =>
    shouldExecute?.()
      ? { success: true, name: `${params.agentId} title` }
      : { success: false, canceled: true, error: 'Canceled' }
}))

const SEED = 'lets pickup https://github.com/stablyai/orca/issues/1'

function createGroups(threadIds: string[]) {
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
    threads: threadIds.map(thread),
    replyMode: { kind: 'all' }
  }
  store.put(group)
  return { store, queues: new Map(), changed: () => {}, named: (saved: BotGroup) => saved }
}

it('keeps an owner rename made while a generated thread title is pending, even to the seed', async () => {
  const groups = createGroups(['renamed', 'untouched'])
  const { store } = groups
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retitling and renaming read only the store, queues, runs and notices.
  const runtime = groups as unknown as BotGroupRuntime
  const answers: ((title: string) => void)[] = []
  const generate = () => new Promise<string | null>((resolve) => answers.push(resolve))
  const title = (id: string) => store.get('room-1').threads?.find((t) => t.id === id)?.title

  const enabled = () => true
  const renamed = retitleBotGroupThread(runtime, 'room-1', 'renamed', SEED, SEED, generate, enabled)
  const untouched = retitleBotGroupThread(
    runtime,
    'room-1',
    'untouched',
    SEED,
    SEED,
    generate,
    enabled
  )
  await renameBotGroupThread(runtime, { groupId: 'room-1', threadId: 'renamed', title: SEED })
  answers.forEach((answer) => answer('Pick up Orca issue'))
  await Promise.all([renamed, untouched])

  expect(title('renamed')).toBe(SEED)
  expect(title('untouched')).toBe('Pick up Orca issue')
  expect(store.get('room-1').revision).toBe(1)
})

it('keeps the seed when automatic naming is disabled while the title write is queued', async () => {
  const groups = createGroups(['thread'])
  const queueGate = Promise.withResolvers<void>()
  groups.queues.set('room-1', queueGate.promise)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retitling reads only the store, queues, runs and notices.
  const runtime = groups as unknown as BotGroupRuntime
  const answer = Promise.withResolvers<string | null>()
  let enabled = true
  const pending = retitleBotGroupThread(
    runtime,
    'room-1',
    'thread',
    SEED,
    SEED,
    () => answer.promise,
    () => enabled
  )

  answer.resolve('Pick up Orca issue')
  await vi.waitFor(() => expect(groups.queues.get('room-1')).not.toBe(queueGate.promise))
  enabled = false
  queueGate.resolve()
  await pending

  expect(groups.store.get('room-1').threads?.[0]?.title).toBe(SEED)
})

it('does not fall back to the default agent when the naming agent is cleared during workspace lookup', async () => {
  const groups = createGroups(['thread'])
  const sourceControlAi = getDefaultSourceControlAiSettings()
  let settings = {
    ...getDefaultSettings('/home/test'),
    defaultTuiAgent: 'claude' as const,
    nativeChatAutoName: true,
    sourceControlAi: {
      ...sourceControlAi,
      actions: setSourceControlActionDefault(sourceControlAi.actions, 'conversationName', {
        agentId: 'codex'
      })
    }
  }
  const workspace = Promise.withResolvers<{
    executionHostId: 'local'
    worktree: { path: string }
  }>()
  const dependencies = {
    ...groups,
    runtime: {
      requireStore: () => ({ getSettings: () => settings }),
      resolveRuntimeFileTarget: () => workspace.promise,
      getCommitMessageAgentEnvironmentResolvers: () => undefined
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This supplies the runtime methods used by configured retitling.
  const runtime = dependencies as unknown as BotGroupRuntime
  const pending = retitleBotGroupThread(runtime, 'room-1', 'thread', SEED, SEED)
  settings = {
    ...settings,
    sourceControlAi: {
      ...settings.sourceControlAi,
      actions: setSourceControlActionDefault(settings.sourceControlAi.actions, 'conversationName', {
        agentId: null
      })
    }
  }
  workspace.resolve({ executionHostId: 'local', worktree: { path: process.cwd() } })
  await pending

  expect(groups.store.get('room-1').threads?.[0]?.title).toBe('codex title')
})
