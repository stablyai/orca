// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitStatusResult } from '../../../../../../shared/git/status/git-status-types'
import { useNativeChatArtifacts } from './use-native-chat-artifacts'

vi.mock('@/store/use-app-store-keys', () => ({ useAppStoreKey: () => true }))
vi.mock('../../links/actions/native-chat-link-click-context', () => ({
  useNativeChatFileOpen: () => ({ worktreeId: 'repo::/repo', worktreePath: '/repo' })
}))
vi.mock('@/lib/workspace/ownership/worktree-git-copy', () => ({
  useWorktreeGitCopyHostId: () => 'local',
  resolveWorktreeGitCopyNow: () => ({ hostId: 'local', transport: { kind: 'local' } })
}))

afterEach(() => {
  vi.unstubAllGlobals()
})

function dirty(...paths: string[]): GitStatusResult {
  return {
    conflictOperation: 'unknown',
    entries: paths.map((path) => ({ path, status: 'untracked', area: 'untracked' }))
  }
}

function observe(initial: GitStatusResult) {
  let status: GitStatusResult | Promise<GitStatusResult> = initial
  vi.stubGlobal('api', {
    git: { status: async () => status, checkIgnored: async () => [] },
    fs: { stat: async () => ({ size: 12, mtime: 1, isDirectory: false }) }
  })
  const { result, rerender } = renderHook(
    ({ working, turn }) => useNativeChatArtifacts('session', working, turn, true),
    { initialProps: { working: true, turn: 'first' } }
  )
  return {
    result,
    update(working: boolean, turn: string, next: typeof status) {
      status = next
      rerender({ working, turn })
    }
  }
}

it('does not count previously dirty files when Git returned an unreadable baseline', async () => {
  const { result, update } = observe({ ...dirty(), readError: 'status unavailable' })
  await act(async () => update(false, 'first', dirty('old.png')))
  expect(result.current?.get('first')).toBeUndefined()
})

it('keeps the running turn as owner if the next key arrives as work stops', async () => {
  const { result, update } = observe(dirty())
  await act(async () => update(false, 'second', dirty('first.png')))
  expect(result.current?.get('first')?.map((file) => file.path)).toEqual(['/repo/first.png'])
  expect(result.current?.has('second')).toBe(false)
})

it('attributes files across queued turns even when the shared boundary resolves last', async () => {
  const { result, update } = observe(dirty())
  const boundary = Promise.withResolvers<GitStatusResult>()
  update(true, 'second', boundary.promise)
  await act(async () => update(false, 'second', dirty('first.png', 'second.pdf')))
  await act(async () => boundary.resolve(dirty('first.png')))
  expect(result.current?.get('first')?.map((file) => file.path)).toEqual(['/repo/first.png'])
  expect(result.current?.get('second')?.map((file) => file.path)).toEqual(['/repo/second.pdf'])
})
