import { beforeEach, expect, it, vi } from 'vitest'
import { loadWebLinkPreview } from './native-chat-web-link-preview'

const { fetchPage } = vi.hoisted(() => ({ fetchPage: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: fetchPage }))

beforeEach(() => {
  fetchPage.mockReset().mockResolvedValue({ kind: 'page', preview: { title: 'Web page' } })
})

it('names a Linear issue from its URL without a request', async () => {
  const url = 'https://linear.app/acme/issue/eng-12/restore-open-folders?view=board#comment-1'
  expect(await loadWebLinkPreview(url, null)).toMatchObject({
    title: 'Restore open folders',
    siteName: 'linear.app · ENG-12'
  })
  expect(fetchPage).not.toHaveBeenCalled()
})

it('shows the issue key when the title is unreadable, and never reorders text', async () => {
  const load = (slug: string) =>
    loadWebLinkPreview(`https://linear.app/a/issue/ENG-1/${slug}`, null)
  expect(await load('50%-off')).toMatchObject({ title: 'ENG-1', siteName: null })
  expect(await load('%E2%80%8D%E2%80%8C')).toMatchObject({ title: 'ENG-1', siteName: null })
  expect(await load('%E2%80%AEfix-login')).toMatchObject({ title: 'Fix login' })
})

it('still fetches lookalike hosts and other Linear pages', async () => {
  for (const url of [
    'https://linear.app.example.com/acme/issue/ENG-1/fix-login',
    'https://linear.app/acme/project/roadmap'
  ]) {
    expect(await loadWebLinkPreview(url, null)).toEqual({ title: 'Web page' })
  }
})
