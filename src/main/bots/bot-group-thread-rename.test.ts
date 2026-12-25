import { expect, it, vi } from 'vitest'
import type { BotGroupMessage } from '../../shared/bots/bot-group'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { setSourceControlActionDefault } from '../../shared/source-control/ai/recipes/source-control-ai-actions'
import { getDefaultSourceControlAiSettings } from '../../shared/source-control/ai/settings/source-control-ai-settings'
import { room, setup } from './bot-group-recovery.test-fixture'
import { titleThread } from './bot-group-thread-rename'

const answers = vi.hoisted(
  () =>
    new Map<
      string,
      {
        started: PromiseWithResolvers<void>
        answer: PromiseWithResolvers<string>
      }
    >()
)
vi.mock(import('../text-generation/commit-message-text-generation'), async (load) => ({
  ...(await load()),
  generateConversationNameFromContext: async ({ firstPrompt }) => {
    const { started, answer } = answers.get(firstPrompt)!
    started.resolve()
    return { success: true, name: await answer.promise }
  }
}))

it('keeps an owner rename to the original excerpt while automatic naming is pending', async () => {
  const source = getDefaultSourceControlAiSettings()
  const settings = {
    ...getDefaultSettings('/home/test'),
    nativeChatAutoName: true,
    sourceControlAi: {
      ...source,
      actions: setSourceControlActionDefault(source.actions, 'conversationName', {
        agentId: 'codex'
      })
    }
  }
  const { groups, store } = setup({
    requireStore: () => ({ getSettings: () => settings }),
    resolveRuntimeFileTarget: async () => ({
      executionHostId: 'local',
      worktree: { path: process.cwd() }
    }),
    getCommitMessageAgentEnvironmentResolvers: () => undefined
  })
  // Member chats are not needed for the persisted thread race.
  vi.spyOn(groups, 'named').mockImplementation((saved) => saved)
  const group = {
    ...room(),
    members: [],
    threads: ['renamed', 'untouched'].map((id) => ({ id, createdAt: 0, members: [] }))
  }
  store.put(group)
  const post = (id: string, text: string) => {
    const message: BotGroupMessage = {
      id,
      groupId: group.id,
      threadId: id,
      sequence: 1,
      author: { kind: 'owner' },
      text,
      createdAt: 1,
      turns: []
    }
    const started = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<string>()
    answers.set(text, { started, answer })
    return { pending: titleThread(groups, id, message), started, answer }
  }
  const seed = 'Please draft a release note'
  const title = (id: string) =>
    store.get(group.id).threads?.find((thread) => thread.id === id)?.title
  const renamed = post('renamed', seed)
  const untouched = post('untouched', 'Please plan the next release')
  expect(title('renamed')).toBe(seed)
  await Promise.all([renamed.started.promise, untouched.started.promise])
  await groups.renameThread({ groupId: group.id, threadId: 'renamed', title: seed })
  renamed.answer.resolve('Release note')
  untouched.answer.resolve('Release plan')
  await Promise.all([renamed.pending, untouched.pending])
  expect(title('renamed')).toBe(seed)
  expect(title('untouched')).toBe('Release plan')
  expect(store.get(group.id).revision).toBe(1)
})
