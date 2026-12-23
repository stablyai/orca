import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { adoptSavedWorkspaceUnread } from './saved-workspace-unread'

const initial = useAppStore.getState()
const id = 'app::/one'
/** Answers this window's writes, in order; main announces a write before it answers it. */
let answers: (() => void)[] = []

beforeEach(() => {
  answers = []
  vi.stubGlobal('window', {
    api: { worktrees: { updateMeta: () => new Promise<void>((done) => answers.push(done)) } }
  })
  useAppStore.setState({
    worktreesByRepo: {
      app: [id, 'app::/two'].map((row) =>
        makeWorktree({ id: row, repoId: 'app', hostId: 'local' })
      ),
      web: [makeWorktree({ id: 'web::/one', repoId: 'web', hostId: 'local' })]
    }
  })
})

afterEach(() => {
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
})

const rows = () => useAppStore.getState().worktreesByRepo
const shown = () => rows().app![0]!.isUnread
const announce = (isUnread: boolean, hostId: 'local' | 'ssh:box' = 'local') =>
  adoptSavedWorkspaceUnread(useAppStore.setState, { worktreeId: id, hostId, isUnread })
const write = (isUnread: boolean) =>
  useAppStore.getState().setWorkspaceUnreadByUser(id, isUnread, 'local')
const answer = async () => {
  answers.shift()!()
  await new Promise((done) => setTimeout(done))
}

it('shows what another window saved, touching only that row', () => {
  const before = rows()
  announce(true)

  expect(shown()).toBe(true)
  expect(rows().app![1]).toBe(before.app![1])
  expect(rows().web).toBe(before.web)

  const after = useAppStore.getState()
  announce(true)
  announce(false, 'ssh:box')
  expect(useAppStore.getState()).toBe(after)
})

it('never goes back to its own older value while a newer write is under way', async () => {
  write(true)
  write(false)
  announce(true)
  expect(shown()).toBe(false)
  await answer()
  expect(shown()).toBe(false)
  announce(false)
  await answer()
  expect(shown()).toBe(false)
})

it.each([
  { name: 'after', order: [true, false], ends: false },
  { name: 'before', order: [false, true], ends: true }
])('ends on what main saved last, the other window writing $name this one', async (row) => {
  write(true)
  row.order.forEach((value) => announce(value))
  await answer()

  expect(shown()).toBe(row.ends)
})
