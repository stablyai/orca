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
import {
  resolveAgentPaneAuthorityKey,
  retireAgentPaneAuthorityAliases
} from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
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
  const load = storage.loadAll.bind(storage)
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
    const layout = makeLayout(
      WT,
      [pane('live', 1), { leafId: LEAF_B, ptyId: seq === 2 ? 'old' : 'replacement' }],
      { root: SPLIT_ROOT }
    )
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

it.each([
  ['live', 'tab-1'],
  [undefined, 'old']
] as const)(
  'automatically moves a disconnected draft only for the same host, workspace, leaf and known process (%s)',
  async (panePtyId, expectedTab) => {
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
    expect([...storage.drafts.keys()].sort()).toEqual(
      [
        `foreign:${LEAF_A}`,
        `old:${LEAF_B}`,
        `${expectedTab}:${LEAF_A}`,
        `unrelated:${LEAF_A}`
      ].sort()
    )
    expect(storage.drafts.get(`${expectedTab}:${LEAF_A}`)?.text).toBe('Unsent')
  }
)

it.each(['live', 'replacement'])(
  'waits for the original terminal when a moved pane is published before its binding (%s)',
  async (ptyId) => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const from = `${TAB_ID}:${LEAF_A}`
    const to = `dest:${LEAF_A}`
    storage.drafts.set(from, { text: 'Unsent', images: [], savedAt: 1 })
    setNativeChatComposerDraftStorageForTests(storage)
    onTestFinished(() => {
      clearNativeChatComposerDraftsForTests()
      retireAgentPaneAuthorityAliases(from)
    })
    await hydrateNativeChatComposerDrafts()
    const { init, emit, bind } = setupLocal([pane('live', 1)])
    await init()
    const layout = makeLayout(WT, [{ leafId: LEAF_A }])
    layout.tabs[0] = { ...layout.tabs[0]!, id: 'dest', entityId: 'dest' }
    layout.groups[0]!.tabIds = ['dest']
    await emit({ type: 'snapshot', epoch: 'epoch-1', seq: 2, workspaces: [{ key: WT, layout }] })
    await nativeChatComposerDraftWritesSettled()
    const unbound = [...storage.drafts.keys()]
    await bind(3, [pane(ptyId, 2)])
    await nativeChatComposerDraftWritesSettled()
    const bound = [...storage.drafts.keys()]
    const owner = ptyId === 'live' ? to : from
    expect(unbound).toEqual([from])
    expect(bound).toEqual([owner])
    expect(resolveAgentPaneAuthorityKey(from)).toBe(owner)
  }
)
