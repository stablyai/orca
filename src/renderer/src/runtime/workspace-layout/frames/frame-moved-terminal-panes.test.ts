import { expect, it, onTestFinished, vi } from 'vitest'
import { hydrateNativeChatComposerDrafts } from '@/components/native-chat/drafts/native-chat-composer-draft-load'
import { nativeChatComposerDraftWritesSettled } from '@/components/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/components/native-chat/drafts/native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/components/native-chat/drafts/native-chat-draft-reset'
import { retireAgentPaneAuthorityAliases } from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import {
  LEAF_A,
  LEAF_B,
  makeLayout,
  pane,
  setupLocal,
  SPLIT_ROOT,
  TAB_ID,
  WT
} from './local-pty-retirement.test-fixture'

it('keeps a draft with the same live pane across two frames and a failed first read', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const read = Promise.withResolvers<void>()
  const load = storage.loadAll
  vi.useFakeTimers()
  storage.loadAll = async () => {
    await read.promise
    storage.loadAll = load
    throw new Error('temporary read failure')
  }
  storage.drafts.set(`${TAB_ID}:${LEAF_A}`, { text: 'Follow me', images: [], savedAt: 1 })
  storage.drafts.set(`${TAB_ID}:${LEAF_B}`, { text: 'Different shell', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  onTestFinished(() => {
    clearNativeChatComposerDraftsForTests()
    vi.useRealTimers()
    retireAgentPaneAuthorityAliases(`${TAB_ID}:${LEAF_A}`)
  })
  const hydrated = hydrateNativeChatComposerDrafts()
  const { init, emit } = setupLocal([pane('live', 1), { leafId: LEAF_B, ptyId: 'old' }], SPLIT_ROOT)
  await init()
  for (const [seq, id] of [
    [2, 'second'],
    [3, 'last']
  ] as const) {
    const layout = makeLayout(WT, [pane('live', 1), { leafId: LEAF_B, ptyId: 'replacement' }], {
      root: SPLIT_ROOT
    })
    layout.tabs[0] = { ...layout.tabs[0]!, id, entityId: id }
    layout.groups[0]!.tabIds = [id]
    await emit({ type: 'snapshot', epoch: 'epoch-1', seq, workspaces: [{ key: WT, layout }] })
  }
  read.resolve()
  await hydrated
  await vi.runOnlyPendingTimersAsync()
  await nativeChatComposerDraftWritesSettled()
  expect(Object.fromEntries([...storage.drafts].map(([key, draft]) => [key, draft.text]))).toEqual({
    [`last:${LEAF_A}`]: 'Follow me',
    [`tab-1:${LEAF_B}`]: 'Different shell'
  })
})
