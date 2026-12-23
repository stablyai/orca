// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { getActiveMarkdownExportPayload } from './markdown-export-extract'

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ openFiles: [{ id: 'release', filePath: 'release.md', mode: 'edit' }] })
  }
}))

it('preserves document content when exporting with an active Find query', async () => {
  const root = document.createElement('div')
  root.innerHTML = `
    <div class="ProseMirror">
      <p>Ship the <strong><span class="rich-markdown-search-match" data-active="true">release</span></strong> today.</p>
      <div data-raw-markdown-html-block class="rich-markdown-search-match">release notes</div>
    </div>`

  const payload = await getActiveMarkdownExportPayload({ fileId: 'release', root })
  const printed = new DOMParser().parseFromString(payload?.html ?? '', 'text/html')

  expect(printed.querySelector('.orca-export-root p')?.textContent).toBe('Ship the release today.')
  expect(printed.querySelector('.orca-export-root strong')?.textContent).toBe('release')
  expect(
    printed.querySelector('.orca-export-root [data-raw-markdown-html-block]')?.textContent
  ).toBe('release notes')
  expect(printed.querySelector('.rich-markdown-search-match')).toBeNull()
})
