import { beforeEach, expect, it, vi } from 'vitest'
import { readMarkdownDropContent, seedMarkdownDropContent } from './markdown-drop-read-scope'
import { markdownPreviewContent } from '@/components/editor/markdown-preview/markdown-preview-content'
import type { MarkdownDropReadScope } from '../../../../../shared/document-preview/doc-preview-file-access'

const fixtures = vi.hoisted(() => ({
  root: '/repo',
  rpc: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: fixtures.rpc }))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ runtimeEnvironments: [] }) } }))
vi.mock('@/store/slices/worktrees/listing/detected-worktree-meta', () => ({
  findKnownWorktreeById: () => ({ path: fixtures.root })
}))
vi.mock('@/lib/workspace/ownership/worktree-owner-route', () => ({
  resolveExactWorktreeRoute: () => ({ kind: 'resolved', route: { executionHostId: 'local' } })
}))
vi.mock('@/lib/workspace/ownership/worktree-operation-route', () => ({
  resolveWorktreeOperationRouteResultForHost: () => ({ kind: 'missing' })
}))

const scope: MarkdownDropReadScope = {
  version: 1,
  workspaceId: 'wt-1',
  workspaceRoot: '/repo',
  executionHostId: 'local',
  runtimeEnvironmentId: null,
  relativePath: 'note.md',
  canonicalRoot: '/real/repo',
  canonicalPath: '/real/repo/note.md',
  generation: 'generation-1'
}
const proof = {
  version: 1 as const,
  canonicalRoot: scope.canonicalRoot,
  canonicalPath: scope.canonicalPath
}

beforeEach(() => {
  fixtures.root = '/repo'
  fixtures.rpc.mockReset()
})

it('uses captured empty text once and requires fresh proof on a forced reload', async () => {
  seedMarkdownDropContent(scope, '', '/repo/note.md')
  expect(await readMarkdownDropContent(scope, '/repo/note.md', true)).toEqual({
    content: '',
    isBinary: false
  })
  fixtures.rpc.mockResolvedValue({ content: 'new', isBinary: false, markdownDropProof: proof })
  expect(await readMarkdownDropContent(scope, '/repo/note.md')).toEqual({
    content: 'new',
    isBinary: false
  })
  expect(fixtures.rpc).toHaveBeenCalledWith(
    { kind: 'local' },
    'files.readDocPreview',
    expect.objectContaining({
      worktree: 'wt-1',
      markdownDrop: {
        version: 1,
        workspaceRoot: '/repo',
        canonicalRoot: '/real/repo',
        canonicalPath: '/real/repo/note.md'
      }
    })
  )
})

it('rejects unproved responses and changed canonical aliases', async () => {
  fixtures.rpc.mockResolvedValueOnce({ content: 'unverified', isBinary: false })
  fixtures.rpc.mockResolvedValueOnce({
    content: 'alias',
    isBinary: false,
    markdownDropProof: { ...proof, canonicalPath: '/real/repo/other.md' }
  })
  await expect(readMarkdownDropContent(scope, '/repo/note.md')).rejects.toThrow(
    'could not be verified'
  )
  await expect(readMarkdownDropContent(scope, '/repo/note.md')).rejects.toThrow(
    'could not be verified'
  )
})

it('rejects a completed read when the registered source root changes', async () => {
  let finish!: (value: unknown) => void
  fixtures.rpc.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  const read = readMarkdownDropContent(scope, '/repo/note.md', true)
  fixtures.root = '/replacement'
  finish({ content: 'old', isBinary: false, markdownDropProof: proof })
  await expect(read).rejects.toThrow('could not be verified')
})

it('does not join reads from different placement generations', async () => {
  fixtures.rpc.mockResolvedValue({ content: 'disk', isBinary: false, markdownDropProof: proof })
  await Promise.all([
    readMarkdownDropContent(scope, '/repo/note.md', true),
    readMarkdownDropContent({ ...scope, generation: 'generation-2' }, '/repo/note.md', true)
  ])
  expect(fixtures.rpc).toHaveBeenCalledTimes(2)
})

it.each(['', 'unsaved'])(
  'keeps the ordinary preview draft %j ahead of verified disk text',
  (draft) => {
    expect(
      markdownPreviewContent(
        { filePath: '/repo/note.md', markdownPreviewSourceFileId: 'edit-id' },
        { 'edit-id': draft },
        'disk'
      )
    ).toEqual({ sourceFileId: 'edit-id', content: draft })
  }
)

it('revalidates a Windows alias using its actual spelling and the captured canonical identity', async () => {
  fixtures.root = 'C:/Repo'
  const windowsScope = {
    ...scope,
    workspaceRoot: 'C:/Repo',
    relativePath: 'Note.md',
    canonicalRoot: 'C:\\Repo',
    canonicalPath: 'C:\\Repo\\Note.md'
  }
  fixtures.rpc.mockResolvedValue({
    content: 'disk',
    isBinary: false,
    markdownDropProof: {
      version: 1,
      canonicalRoot: windowsScope.canonicalRoot,
      canonicalPath: windowsScope.canonicalPath
    }
  })
  expect(await readMarkdownDropContent(windowsScope, 'C:\\Repo\\note.md')).toEqual({
    content: 'disk',
    isBinary: false
  })
  expect(fixtures.rpc).toHaveBeenCalledWith(
    { kind: 'local' },
    'files.readDocPreview',
    expect.objectContaining({
      relativePath: 'note.md',
      markdownDrop: expect.objectContaining({
        canonicalPath: windowsScope.canonicalPath
      })
    })
  )
})

it('rejects a differently spelled Windows root even when it folds to the same path', async () => {
  fixtures.root = 'C:/Repo'
  const windowsScope = { ...scope, workspaceRoot: 'C:/Repo' }
  await expect(readMarkdownDropContent(windowsScope, 'C:/repo/note.md', true)).rejects.toThrow()
  expect(fixtures.rpc).not.toHaveBeenCalled()
})
