// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { useSourceControlEntryMutations } from './use-entry-mutations'

afterEach(() => {
  toast.dismiss()
  useAppStore.setState({ activeWorktreeId: null })
  vi.unstubAllGlobals()
})

it('keeps a newer failure when an older change in the same worktree then succeeds, until a later one does', async () => {
  const pending = new Map<string, PromiseWithResolvers<void>>()
  const unstage = ({ filePath }: { filePath: string }): Promise<void> => {
    const reply = Promise.withResolvers<void>()
    pending.set(filePath, reply)
    return reply.promise
  }
  vi.stubGlobal('api', { git: { unstage } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  useAppStore.setState({ activeWorktreeId: 'repo::/work' })
  const { result } = renderHook(() =>
    useSourceControlEntryMutations({
      activeRepoTarget: { kind: 'local' },
      activeWorktreeId: 'repo::/work',
      worktreePath: '/work',
      refreshActiveGitStatusAfterMutation: async () => {}
    })
  )
  const shown = (): unknown[] =>
    toast.getToasts().map((entry) => ('title' in entry ? entry.title : null))

  const older = result.current.handleUnstage('older.ts')
  const newer = result.current.handleUnstage('newer.ts')
  await act(async () => {
    pending.get('newer.ts')?.reject(new Error('index.lock exists'))
    await newer
  })
  await act(async () => {
    pending.get('older.ts')?.resolve()
    await older
  })
  expect(shown()).toEqual(['Failed to unstage “newer.ts”'])

  const again = result.current.handleUnstage('newer.ts')
  await act(async () => {
    pending.get('newer.ts')?.resolve()
    await again
  })
  expect(shown()).toEqual([])
})
