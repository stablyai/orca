import { afterEach, expect, it, vi } from 'vitest'
import { mintDocPreviewGrant, revokeAllDocPreviewGrants } from './doc-preview-grant-registry'
import { handleDocPreviewRequest } from './doc-preview-protocol'

const call = vi.hoisted(() => vi.fn())
vi.mock('../../ipc/runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: call
}))
vi.mock('../../ipc/runtime-environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => '/user-data'
}))

afterEach(() => revokeAllDocPreviewGrants())

it('keeps scripted charts working with missing images and reads only the entry for ordinary or image-free pages', async () => {
  const scratch = `/chat-scratch/${'a'.repeat(32)}`
  const chart =
    '<canvas></canvas><script>document.querySelector("canvas").getContext("2d").fillRect(0,0,40,20)</script>'
  const page = `${chart}<img src="missing.png">`
  async function open(
    root: string,
    content: string,
    image: unknown = { ok: false, error: 'not_found' }
  ): Promise<Response> {
    const grant = mintDocPreviewGrant({
      owner: {
        kind: 'runtime',
        environmentId: 'paired',
        worktreeRoot: root,
        worktreeSelector: `path:${root}`
      },
      root,
      entryRelativePath: 'page.html',
      browserPageId: 'preview'
    })
    call
      .mockReset()
      .mockResolvedValueOnce({ ok: true, result: { content, isBinary: false } })
      .mockResolvedValue({ ok: true, result: image })
    return handleDocPreviewRequest(new Request(`orca-preview://${grant.id}/page.html`))
  }

  let previewPolicy = ''
  for (const [root, html] of [
    ['/project', page],
    [scratch, '<p>Hello</p>']
  ] as const) {
    const response = await open(root, html)
    expect(await response.text()).toBe(html)
    previewPolicy = response.headers.get('Content-Security-Policy') ?? ''
    expect(previewPolicy).toContain("script-src 'self' 'unsafe-inline'")
    expect(call).toHaveBeenCalledTimes(1)
  }

  // Images a script picks stay as paths, so a filled-in page must still be able to request them.
  expect(previewPolicy.split('; ')).toContain("img-src 'self' data:")
  const loaded = await open(scratch, '<img src="day.png">', {
    ok: true,
    revision: 'r1',
    mimeType: 'image/png',
    sizeBytes: 8,
    offset: 0,
    base64: 'iVBORw0KGgo='
  })
  expect(await loaded.text()).toBe('<img src="data:image/png;base64,iVBORw0KGgo=">')
  expect(loaded.headers.get('Content-Security-Policy')).toBe(previewPolicy)

  const visual = await open(scratch, page)
  const body = await visual.text()
  expect(body).toContain(chart)
  expect(decodeURIComponent(body)).toContain('Image not found')
  expect(body).not.toContain('src="missing.png"')
  expect(visual.headers.get('Content-Security-Policy')).toBe(previewPolicy)
  expect(visual.headers.get('Content-Length')).toBe(String(Buffer.byteLength(body)))
})
