import { describe, expect, it } from 'vitest'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { loadMarkdownPreviewImage, markdownImageLocalPath } from './mobile-markdown-image-source'

const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'

// A host that serves one small SVG and records which workspace path each read asked for.
function svgHost() {
  const reads: unknown[] = []
  const client: MobileFilePreviewRpcSender = {
    sendRequest: async (method, params) => {
      reads.push(params)
      return method === 'files.read'
        ? { id: 'r', ok: true, result: { content: svg, truncated: false, byteLength: svg.length } }
        : { id: 'x', ok: false, error: { code: 'not_found', message: 'missing' } }
    }
  }
  return { client, reads }
}

describe('loadMarkdownPreviewImage', () => {
  // GitHub reads a path that starts with one slash from the repository root.
  it.each([
    ['logo.svg', 'docs/logo.svg'],
    ['/assets/logo.svg', 'assets/logo.svg'],
    ['/assets/100%/hash%23literal.svg#L1', 'assets/100%/hash#literal.svg'],
    ['C#/logo.svg', 'docs/C#/logo.svg'],
    ['/docs/C#/logo.svg#gh-dark-mode-only', 'docs/C#/logo.svg'],
    ['assets/step#1.svg?v=1', 'docs/assets/step#1.svg'],
    ['C#/diagram.svg?v=1#gh-light-mode-only', 'docs/C#/diagram.svg']
  ])('reads %s from %s', async (href, relativePath) => {
    const host = svgHost()
    const image = await loadMarkdownPreviewImage(host.client, 'wt', 'docs/guide.md', href)
    expect(image.startsWith('data:image/svg+xml')).toBe(true)
    expect(host.reads[0]).toMatchObject({ relativePath })
  })

  it.each([
    '/../logo.svg',
    '//server/share/logo.svg',
    'file:///assets/logo.svg',
    'file:assets/logo.svg',
    'sandbox:/assets/logo.svg'
  ])('refuses %s', async (href) => {
    const host = svgHost()
    await expect(
      loadMarkdownPreviewImage(host.client, 'wt', 'docs/guide.md', href)
    ).rejects.toThrow()
    expect(host.reads).toEqual([])
  })

  it('strips query and fragment suffixes without cutting # inside the path', () => {
    expect(markdownImageLocalPath('C#/logo.svg')).toBe('C#/logo.svg')
    expect(markdownImageLocalPath('/docs/C#/logo.svg#gh-dark-mode-only')).toBe('/docs/C#/logo.svg')
    expect(markdownImageLocalPath('assets/step#1.png#L1')).toBe('assets/step#1.png')
    expect(markdownImageLocalPath('C#/diagram.svg?v=1#gh-light-mode-only')).toBe('C#/diagram.svg')
    expect(markdownImageLocalPath('#section.png')).toBe('')
  })
})
