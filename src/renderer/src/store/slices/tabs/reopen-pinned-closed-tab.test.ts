// @vitest-environment happy-dom
import type * as RuntimeRpcCallModule from '../../../runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CreateTerminalTabCommand } from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-terminal-tab-params'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { drawTabsFromMain, type TabsDrawnFromMain } from './tabs-drawn-from-main.test-fixture'

vi.mock('../../../runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const { runtimeRpcClientWithLayoutApply } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const actual = await importOriginal<typeof RuntimeRpcCallModule>()
  const base = runtimeRpcClientWithLayoutApply({
    ...actual,
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
  async function callRuntimeRpc<TResult>(
    target: Parameters<typeof actual.callRuntimeRpc>[0],
    method: string,
    params?: unknown,
    options?: Parameters<typeof actual.callRuntimeRpc>[3]
  ): Promise<TResult> {
    if (
      target.kind === 'local' &&
      method === 'terminal.create' &&
      typeof params === 'object' &&
      params !== null &&
      'windowTabCreate' in params
    ) {
      const parsed = CreateTerminalTabCommand.parse(params.windowTabCreate)
      const reply = await layoutApplyTestTransport.call({ command: parsed })
      const response = reply.ok
        ? { terminal: { ptyId: 'pty-created' }, frameSeq: reply.frameSeq }
        : { refused: reply.code, frameSeq: reply.frameSeq }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal.create callers expect WindowTabCreateReply.
      return response as TResult
    }
    return base.callRuntimeRpc<TResult>(target, method, params, options)
  }
  return { ...base, callRuntimeRpc }
})
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const { useAppStore } = await import('@/store')

const WT = 'wt-1'
let main: TabsDrawnFromMain | undefined

beforeEach(async () => {
  useAppStore.setState({
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local',
    getKnownWorktreeById: (id: string) =>
      id === WT ? makeWorktree({ id, repoId: 'repo-1', path: '/repo' }) : undefined
  })
  main = await drawTabsFromMain(useAppStore)
})

afterEach(() => {
  main?.close()
  main = undefined
  // Browser page handles change only through their own writes; carry them across the reset.
  const { remoteBrowserPageHandlesByPageId } = useAppStore.getState()
  useAppStore.setState({ ...useAppStore.getInitialState(), remoteBrowserPageHandlesByPageId }, true)
})

/** The group's tabs by name, a pinned one starred. */
function tabBar(): string[] {
  const state = useAppStore.getState()
  const tabs = state.unifiedTabsByWorktree[WT] ?? []
  return (state.groupsByWorktree[WT]?.[0]?.tabOrder ?? []).map((id) => {
    const tab = tabs.find((candidate) => candidate.id === id)
    return `${tab?.customLabel ?? tab?.label}${tab?.isPinned ? '*' : ''}`
  })
}

function unifiedIdOf(entityId: string): string {
  const tab = useAppStore.getState().unifiedTabsByWorktree[WT]?.find((t) => t.entityId === entityId)
  if (!tab) {
    throw new Error(`no tab for ${entityId}`)
  }
  return tab.id
}

type TabKind = {
  open: (name: string, groupId?: string) => Promise<string>
  close: (entityId: string) => Promise<void>
}

const terminal: TabKind = {
  open: async (name, groupId) => {
    // Why: these cases are about one group's tab bar; keep each open out of lone-pane placement.
    const { id } = useAppStore
      .getState()
      .createTab(WT, groupId, undefined, { placementFixed: true })
    await main!.settle()
    useAppStore.getState().setTabCustomTitle(id, name)
    await main!.settle()
    return id
  },
  close: async (id) => {
    useAppStore.getState().closeTab(id)
    await main!.settle()
  }
}

const editor: TabKind = {
  open: async (name, groupId) => {
    const filePath = `/repo/${name}`
    useAppStore
      .getState()
      .openFile(
        { filePath, relativePath: name, worktreeId: WT, language: 'plaintext', mode: 'edit' },
        { targetGroupId: groupId, placementFixed: true }
      )
    await main!.settle()
    return filePath
  },
  close: async (id) => {
    useAppStore.getState().closeFile(id)
    await main!.settle()
  }
}

const browser: TabKind = {
  open: async (name, groupId) => {
    const { id } = useAppStore
      .getState()
      .createBrowserTab(WT, `https://${name}.test/`, { title: name, targetGroupId: groupId })
    await main!.settle()
    return id
  },
  close: async (id) => {
    useAppStore.getState().closeBrowserTab(id)
    await main!.settle()
  }
}

/** Opens A, B, C, pins A and B, closes the `closed`th, and presses Reopen Closed Tab. */
async function closePinnedRunTabAndReopen(kind: TabKind, closed: number): Promise<void> {
  const ids: string[] = []
  for (const name of ['A', 'B', 'C']) {
    ids.push(await kind.open(name))
  }
  useAppStore.getState().pinTab(unifiedIdOf(ids[0]))
  useAppStore.getState().pinTab(unifiedIdOf(ids[1]))
  await main!.settle()
  expect(tabBar()).toEqual(['A*', 'B*', 'C'])
  await kind.close(ids[closed])
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
  await main!.settle()
}

it.each([
  ['terminal', terminal],
  ['editor', editor],
  ['browser', browser]
])('reopens a closed pinned %s tab pinned, in its place', async (_name, kind) => {
  await closePinnedRunTabAndReopen(kind, 0)
  expect(tabBar()).toEqual(['A*', 'B*', 'C'])
})

it('reopens a closed unpinned tab unpinned', async () => {
  await closePinnedRunTabAndReopen(terminal, 2)
  expect(tabBar()).toEqual(['A*', 'B*', 'C'])
})

it.each([
  ['terminal', terminal],
  ['editor', editor]
])('keeps a reopened pinned %s tab inside a pinned run that shrank', async (_name, kind) => {
  const ids: string[] = []
  for (const name of ['A', 'B', 'C']) {
    ids.push(await kind.open(name))
  }
  useAppStore.getState().pinTab(unifiedIdOf(ids[0]))
  useAppStore.getState().pinTab(unifiedIdOf(ids[1]))
  await main!.settle()
  await kind.close(ids[1])
  useAppStore.getState().unpinTab(unifiedIdOf(ids[0]))
  await main!.settle()
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
  await main!.settle()
  expect(tabBar()).toEqual(['B*', 'A', 'C'])
})

it('keeps a reopened unpinned tab out of a pinned run that grew', async () => {
  const ids: string[] = []
  for (const name of ['A', 'B', 'C', 'D']) {
    ids.push(await terminal.open(name))
  }
  useAppStore.getState().pinTab(unifiedIdOf(ids[0]))
  await main!.settle()
  await terminal.close(ids[1])
  useAppStore.getState().pinTab(unifiedIdOf(ids[2]))
  useAppStore.getState().pinTab(unifiedIdOf(ids[3]))
  await main!.settle()
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
  await main!.settle()
  expect(tabBar()).toEqual(['A*', 'C*', 'D*', 'B'])
})

it.each([
  ['terminal', terminal],
  ['editor', editor],
  ['browser', browser]
])('reopens a pinned %s tab pinned after its split group closed', async (_name, kind) => {
  await kind.open('A')
  await kind.open('B')
  const leftGroupId = useAppStore.getState().groupsByWorktree[WT]?.[0]?.id ?? ''
  const rightGroupId =
    useAppStore.getState().createEmptySplitGroup(WT, leftGroupId, 'right', { activate: true }) ?? ''
  await main!.settle()
  const splitId = await kind.open('C', rightGroupId)
  useAppStore.getState().pinTab(unifiedIdOf(splitId))
  await main!.settle()
  await kind.close(splitId)
  expect(useAppStore.getState().groupsByWorktree[WT]?.map(({ id }) => id)).toEqual([leftGroupId])
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
  await main!.settle()
  expect(tabBar()).toEqual(['C*', 'A', 'B'])
})

it('leaves an open copy of a file unpinned when its closed pinned split copy reopens there', async () => {
  await editor.open('A')
  const filePath = await editor.open('B')
  const leftGroupId = useAppStore.getState().groupsByWorktree[WT]?.[0]?.id ?? ''
  const rightGroupId =
    useAppStore.getState().createEmptySplitGroup(WT, leftGroupId, 'right', { activate: true }) ?? ''
  await main!.settle()
  await editor.open('B', rightGroupId)
  const splitCopy = useAppStore
    .getState()
    .unifiedTabsByWorktree[WT]?.find(
      (tab) => tab.entityId === filePath && tab.groupId === rightGroupId
    )
  useAppStore.getState().pinTab(splitCopy?.id ?? '')
  await main!.settle()
  useAppStore.getState().closeUnifiedTab(splitCopy?.id ?? '')
  await main!.settle()
  expect(useAppStore.getState().groupsByWorktree[WT]?.map(({ id }) => id)).toEqual([leftGroupId])
  expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
  await main!.settle()
  expect(tabBar()).toEqual(['A', 'B'])
})
