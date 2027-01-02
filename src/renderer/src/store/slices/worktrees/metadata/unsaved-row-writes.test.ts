import { beforeEach, expect, it, vi } from 'vitest'
import type { Worktree } from '#shared/worktree/types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { persistWorktreeMeta } from './worktree-meta-persist'

vi.mock('./worktree-meta-persist', () => ({ persistWorktreeMeta: vi.fn() }))

const id = 'repo-1::/wt'
const host = { executionHostId: 'local' as const }

/** A store whose host answers only when told to, and whose refetch never brings anything back. */
function openStore() {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const answers: { save: () => void; refuse: () => void }[] = []
  vi.mocked(persistWorktreeMeta).mockImplementation(
    () =>
      new Promise((resolve, reject) =>
        answers.push({ save: resolve, refuse: () => reject(new Error('server away')) })
      )
  )
  const row = makeWorktree({ id, repoId: 'repo-1', hostId: 'local', workspaceStatus: 'todo' })
  const detected = {
    ...row,
    ownership: 'orca-managed' as const,
    selectedCheckout: false,
    visible: true
  }
  const store = createTestStore()
  store.setState({
    worktreesByRepo: { 'repo-1': [row] },
    detectedWorktreesByRepo: {
      'repo-1': { repoId: 'repo-1', authoritative: true, source: 'git', worktrees: [detected] }
    },
    fetchWorktrees: vi.fn().mockResolvedValue(false)
  })
  const shown = <Field extends keyof Worktree>(field: Field) => [
    store.getState().worktreesByRepo['repo-1'][0][field],
    store.getState().detectedWorktreesByRepo['repo-1'].worktrees[0][field]
  ]
  return { store, answers, shown }
}

beforeEach(() => vi.restoreAllMocks())

it('returns to the saved status after two quick writes that both failed', async () => {
  const { store, answers, shown } = openStore()
  const { updateWorktreeMeta, updateWorktreesMeta } = store.getState()
  const first = updateWorktreeMeta(id, { workspaceStatus: 'in-progress' }, host)
  const second = updateWorktreesMeta([
    { worktreeId: id, updates: { workspaceStatus: 'done', manualOrder: 5 }, ...host }
  ])
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  answers[0].refuse()
  await first
  expect(shown('workspaceStatus')).toEqual(['done', 'done'])
  answers[1].refuse()
  await second
  expect(shown('workspaceStatus')).toEqual(['todo', 'todo'])
  expect(shown('manualOrder')).toEqual([undefined, undefined])
})

it('returns to the write that was saved when only the next one failed', async () => {
  const { store, answers, shown } = openStore()
  const { updateWorktreeMeta } = store.getState()
  const first = updateWorktreeMeta(id, { workspaceStatus: 'in-progress' }, host)
  const second = updateWorktreeMeta(id, { workspaceStatus: 'done' }, host)
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  answers[0].save()
  await first
  answers[1].refuse()
  await second
  expect(shown('workspaceStatus')).toEqual(['in-progress', 'in-progress'])
})

it('keeps what the host sent while a write was failing', async () => {
  const { store, answers, shown } = openStore()
  const write = store.getState().updateWorktreeMeta(id, { workspaceStatus: 'done' }, host)
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  const row = store.getState().worktreesByRepo['repo-1'][0]
  store.setState({ worktreesByRepo: { 'repo-1': [{ ...row, workspaceStatus: 'in-review' }] } })
  answers[0].refuse()
  await write
  expect(shown('workspaceStatus')[0]).toBe('in-review')
})

it('returns to the saved name after clearing it failed', async () => {
  const { store, answers, shown } = openStore()
  const named = {
    branch: 'refs/heads/main',
    displayName: 'Custom',
    displayNameMode: 'fixed'
  } as const
  store.setState((s) => ({
    worktreesByRepo: { 'repo-1': [{ ...s.worktreesByRepo['repo-1'][0], ...named }] },
    detectedWorktreesByRepo: {
      'repo-1': {
        ...s.detectedWorktreesByRepo['repo-1'],
        worktrees: [{ ...s.detectedWorktreesByRepo['repo-1'].worktrees[0], ...named }]
      }
    }
  }))
  const write = store.getState().updateWorktreeMeta(id, { displayName: '' }, host)
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  expect(shown('displayName')).toEqual(['main', 'main'])
  answers[0].refuse()
  await write
  expect(shown('displayName')).toEqual(['Custom', 'Custom'])
  expect(shown('displayNameMode')).toEqual(['fixed', 'fixed'])
})
