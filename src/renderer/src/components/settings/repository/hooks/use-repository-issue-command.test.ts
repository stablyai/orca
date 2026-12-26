// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { IssueCommandReadResult } from '../../../../../../shared/rpc-contract/repo-rpc-results'
import { useRepositoryIssueCommand } from './use-repository-issue-command'

const { read, write } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('@/runtime/repo-hooks/runtime-hooks-client', () => ({
  readRuntimeIssueCommand: read,
  writeRuntimeIssueCommand: write
}))

afterEach(cleanup)

it('sends a clear made while the first save is still pending', async () => {
  const blank: IssueCommandReadResult = {
    localContent: null,
    sharedContent: 'Shared prompt',
    effectiveContent: 'Shared prompt',
    localFilePath: '/repo/.orca/review-command',
    source: 'shared'
  }
  read.mockResolvedValue(blank)
  write.mockReturnValue(new Promise<void>(() => {}))
  const { result } = renderHook(() =>
    useRepositoryIssueCommand({
      repoId: 'repo',
      repoHostIdentity: 'local',
      selectedHostId: 'local',
      kind: 'review'
    })
  )
  await waitFor(() => expect(result.current.hasSharedIssueCommand).toBe(true))

  for (const draft of ['Mine', '']) {
    act(() => result.current.setIssueCommandDraft(draft))
    act(() => void result.current.commitIssueCommand())
  }

  expect(write.mock.calls.map((call) => call[2])).toEqual(['Mine', ''])
})
