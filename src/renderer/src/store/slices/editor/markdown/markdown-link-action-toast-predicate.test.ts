// #55399: the refusal toast must only fire for a file link that names no file.
//
// The other store test mocks the toast module, so it cannot see the module's own predicate. That
// predicate is observable here: `mailto:`, `tel:` and other non-file schemes also resolve to
// `null`, and without the predicate every one of them would show "File not found: mailto:…".
// This asserts the real predicate, mocking only its external edges (sonner, the openers).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const toastError = vi.fn()
const openMarkdownExternalUrl = vi.fn()

vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }))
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
  toastError.mockReset()
  openMarkdownExternalUrl.mockReset()
})

describe('store entry explains only a refused file link', () => {
  it('explains a link whose :line suffix leaves no file name', async () => {
    await action()(':30', ctx)

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError.mock.calls[0]![0]).toContain(':30')
  })

  it.each(['mailto:team@example.com', 'tel:+15550100'])(
    'stays silent for %s, which resolves to nothing but names no file',
    async (href) => {
      await action()(href, ctx)

      // Explicit messages so a failure says which side effect fired, not just "vi.fn()".
      expect(openMarkdownExternalUrl, 'a non-file link must not be opened').not.toHaveBeenCalled()
      expect(toastError, 'a non-file link must not show the refusal toast').not.toHaveBeenCalled()
    }
  )
})
