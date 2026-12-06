// #55399 regression for the store entry: a refused `:line` link must explain itself and stop.
//
// The resolver test pins the classification; this pins the *action* so a future change cannot
// silently re-route a refused link into an open request.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const showRefusedMarkdownFileLinkToast = vi.fn()
const openMarkdownExternalUrl = vi.fn()

vi.mock('@/components/editor/markdown/link-routing/markdown-refused-file-link-toast', () => ({
  showRefusedMarkdownFileLinkToast: (...args: unknown[]) =>
    showRefusedMarkdownFileLinkToast(...args)
}))
vi.mock('@/components/editor/markdown/link-routing/markdown-external-url-open', () => ({
  openMarkdownExternalUrl: (...args: unknown[]) => openMarkdownExternalUrl(...args)
}))
vi.mock('@/lib/links/link-open-request', () => ({ beginLinkOpenRequest: () => () => true }))

const { createMarkdownLinkAction } = await import('./markdown-link-action')

function action() {
  const get = () => ({
    openFiles: [],
    activateMarkdownLink: () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the action reads only openFiles from get()'s result.
  return createMarkdownLinkAction(() => {}, get as never).activateMarkdownLink
}

const ctx = {
  sourceFilePath: '/repo/README.md',
  worktreeId: 'wt-1',
  worktreeRoot: '/repo',
  sourceOwner: { kind: 'local' as const },
  runtimeEnvironmentId: null
}

beforeEach(() => {
  showRefusedMarkdownFileLinkToast.mockReset()
  openMarkdownExternalUrl.mockReset()
})

describe.each([':30', 'docs/:30', '.:30', ':30#L5'])(
  'activateMarkdownLink on a link that names no file: %s',
  (href) => {
    it('explains the refusal and opens nothing', async () => {
      await action()(href, ctx)

      expect(showRefusedMarkdownFileLinkToast).toHaveBeenCalledWith(href, '/repo/README.md')
      expect(openMarkdownExternalUrl).not.toHaveBeenCalled()
    })
  }
)

it('does not explain a link that is absent', async () => {
  await action()(undefined, ctx)
  expect(showRefusedMarkdownFileLinkToast).not.toHaveBeenCalled()
})

it('does not treat an in-document anchor as a refusal', async () => {
  await action()('#section', ctx)
  expect(showRefusedMarkdownFileLinkToast).not.toHaveBeenCalled()
})
