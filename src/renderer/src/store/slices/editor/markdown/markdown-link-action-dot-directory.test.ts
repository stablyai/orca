// #55399: the store entry must stop a `:line` link whose final segment is `.` or `..` before it
// stats or opens anything. It shares the resolver with preview/rich, so this pins the store caller.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const statRuntimePath = vi.fn()
const openMarkdownExternalUrl = vi.fn()

vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: (...args: unknown[]) => statRuntimePath(...args)
}))
vi.mock('@/components/editor/markdown/link-routing/markdown-external-url-open', () => ({
  openMarkdownExternalUrl: (...args: unknown[]) => openMarkdownExternalUrl(...args)
}))
vi.mock('@/lib/links/link-open-request', () => ({ beginLinkOpenRequest: () => () => true }))

const { createMarkdownLinkAction } = await import('./markdown-link-action')

function action() {
  const openFile = vi.fn()
  const get = () => ({ openFiles: [], openFile })
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused link returns before reading anything else from the store.
    activate: createMarkdownLinkAction(() => {}, get as never).activateMarkdownLink,
    openFile
  }
}

const ctx = {
  sourceFilePath: '/repo/README.md',
  worktreeId: 'wt-1',
  worktreeRoot: '/repo',
  sourceOwner: { kind: 'local' as const },
  runtimeEnvironmentId: null
}

beforeEach(() => {
  statRuntimePath.mockReset()
  openMarkdownExternalUrl.mockReset()
})

describe.each(['.:30', '.:30#L5', 'docs/.:30', 'docs/./..:30#L5', 'docs/..:30', 'docs/..:30#L5'])(
  'activateMarkdownLink on %s',
  (href) => {
    it('opens nothing and does not stat the directory', async () => {
      const { activate, openFile } = action()
      await activate(href, ctx)

      expect(statRuntimePath).not.toHaveBeenCalled()
      expect(openFile).not.toHaveBeenCalled()
      expect(openMarkdownExternalUrl).not.toHaveBeenCalled()
    })
  }
)
