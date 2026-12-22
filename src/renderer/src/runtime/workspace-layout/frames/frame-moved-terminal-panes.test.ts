import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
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

it.each(['live', undefined])(
  'recovers a disconnected draft only for the same host, workspace, leaf and any known process (%s)',
  async (panePtyId) => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const owner = {
      workspaceId: WT,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      panePtyId
    } as const
    const draft = { text: 'Unsent', images: [], savedAt: 1, owner }
    storage.drafts.set(`old:${LEAF_A}`, draft)
    storage.drafts.set(`foreign:${LEAF_A}`, {
      ...draft,
      owner: { ...owner, executionHostId: toRuntimeExecutionHostId('other') }
    })
    storage.drafts.set(`unrelated:${LEAF_A}`, {
      ...draft,
      owner: { ...owner, workspaceId: 'elsewhere' }
    })
    storage.drafts.set(`old:${LEAF_B}`, { ...draft, owner: { ...owner, panePtyId: 'gone' } })
    setNativeChatComposerDraftStorageForTests(storage)
    onTestFinished(clearNativeChatComposerDraftsForTests)
    const { init } = setupLocal(
      [pane('live', 1), { leafId: LEAF_B, ptyId: 'replacement' }],
      SPLIT_ROOT
    )
    await init()
    await hydrateNativeChatComposerDrafts()
    await nativeChatComposerDraftWritesSettled()
    expect([...storage.drafts.keys()].sort()).toEqual([
      `foreign:${LEAF_A}`,
      `old:${LEAF_B}`,
      `tab-1:${LEAF_A}`,
      `unrelated:${LEAF_A}`
    ])
    expect(storage.drafts.get(`tab-1:${LEAF_A}`)?.text).toBe('Unsent')
  }
)
