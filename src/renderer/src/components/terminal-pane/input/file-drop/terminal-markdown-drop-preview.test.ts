import { beforeEach, expect, it, vi } from 'vitest'
import { captureMarkdownDropPreview } from './terminal-markdown-drop-preview'

const fixtures = vi.hoisted(() => ({
  rpc: vi.fn(),
  open: vi.fn(),
  seed: vi.fn(),
  root: '/repo',
  scopeCapable: false
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: fixtures.rpc }))
vi.mock('@/runtime/workspace-layout/server/server-layout-apply-routes', () => ({
  serverLayoutApplyRoute: () => ({ holdsMarkdownDropScope: fixtures.scopeCapable })
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ openFiles: [] }) } }))
vi.mock('@/lib/files/drop/markdown-drop-read-scope', () => ({
  markdownDropWorkspaceRoot: () => fixtures.root,
  markdownDropRelativePath: () => 'note.md',
  seedMarkdownDropContent: fixtures.seed
}))
vi.mock('./open-dropped-markdown-preview', () => ({ openDroppedMarkdownPreview: fixtures.open }))

const owner = {
  workspaceId: 'source',
  executionHostId: 'local' as const,
  runtimeEnvironmentId: null
}

beforeEach(() => {
  fixtures.root = '/repo'
  fixtures.scopeCapable = false
  fixtures.rpc.mockReset()
  fixtures.open.mockReset()
  fixtures.seed.mockReset()
})

it('refuses before placement on a failed or unsupported host read', async () => {
  const preview = captureMarkdownDropPreview(owner, '/repo/note.md', 'terminal-workspace')!
  fixtures.rpc.mockRejectedValueOnce(new Error('read failed'))
  expect(await preview.open(() => true)).toBe(false)
  fixtures.rpc.mockResolvedValueOnce({
    content: 'old host',
    isBinary: false,
    canonicalBoundaryVerified: true
  })
  expect(await preview.open(() => true)).toBe(false)
  expect(fixtures.open).not.toHaveBeenCalled()
  expect(fixtures.seed).not.toHaveBeenCalled()
})

it('does not place after the captured terminal changes during the read', async () => {
  const preview = captureMarkdownDropPreview(owner, '/repo/note.md', 'terminal-workspace')!
  let current = true
  fixtures.rpc.mockImplementationOnce(async () => {
    current = false
    return {
      content: 'text',
      isBinary: false,
      canonicalBoundaryVerified: true,
      markdownDropProof: { version: 1, canonicalRoot: '/repo', canonicalPath: '/repo/note.md' }
    }
  })
  expect(await preview.open(() => current)).toBe(false)
  expect(fixtures.open).not.toHaveBeenCalled()
})

it('places the verified text under the source workspace while retaining the terminal placement', async () => {
  const preview = captureMarkdownDropPreview(owner, '/repo/note.md', 'terminal-workspace')!
  fixtures.rpc.mockResolvedValueOnce({
    content: '',
    isBinary: false,
    canonicalBoundaryVerified: true,
    markdownDropProof: { version: 1, canonicalRoot: '/repo', canonicalPath: '/repo/note.md' }
  })
  fixtures.open.mockResolvedValueOnce(true)
  expect(await preview.open(() => true)).toBe(true)
  expect(fixtures.seed).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceId: 'source', relativePath: 'note.md' }),
    '',
    '/repo/note.md'
  )
  expect(fixtures.open).toHaveBeenCalledWith(
    expect.any(Function),
    expect.objectContaining({ worktreeId: 'source' }),
    'terminal-workspace',
    expect.objectContaining({ canonicalPath: '/repo/note.md' })
  )
})

it('requires a paired layout owner that preserves scoped views', () => {
  const remote = { ...owner, runtimeEnvironmentId: 'remote' }
  expect(captureMarkdownDropPreview(remote, '/repo/note.md', 'placement')).toBeNull()
  fixtures.scopeCapable = true
  expect(captureMarkdownDropPreview(remote, '/repo/note.md', 'placement')).not.toBeNull()
})
