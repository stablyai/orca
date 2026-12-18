import { expect, it } from 'vitest'
import { bundleHtmlAssets } from './html-artifact-assets'

it('embeds deferred scripts and resolves nested CSS paths without interpreting script text', async () => {
  const files = new Map([
    ['styles/site.css', '@import "./colors.css";a{background:url(../badge.svg#mark)}'],
    ['styles/colors.css', 'a{color:red}'],
    ['badge.svg', '<svg/>'],
    ['run.js', 'ok()']
  ])
  const html =
    '<link rel="stylesheet" href="styles/site.css?v=2"><script defer src="run.js"></script><script>let s=\'<img src="private.png">\'</script>'
  const { content, included, omitted } = await bundleHtmlAssets(html, 'index.html', async (path) =>
    new TextEncoder().encode(files.get(path))
  )
  expect(omitted.size).toBe(0)
  expect(included).toEqual(new Set(files.keys()))
  expect(content).toContain('<script defer src="data:text/javascript;base64,b2soKQ=="></script>')
  const css = atob(content.split('base64,')[1].split('"')[0])
  expect(css).toContain('@import "data:text/css;base64,YXtjb2xvcjpyZWR9"')
  expect(css).toContain('url(data:image/svg+xml;base64,PHN2Zy8+#mark)')
  expect(content).toContain('<img src="private.png">')
})

it('never opens absolute, hidden, encoded traversal, unsupported or remote resources', async () => {
  const html = [
    '../a.png',
    '/a.png',
    '%2e%2e/a.png',
    '%2fa.png',
    'a%5cb.png',
    'C:/a.png',
    '.git/a.png',
    'a.env',
    'file:///a.png',
    'https://example.org/a.png',
    '//example.org/a.png',
    'data:image/png;base64,YQ=='
  ]
    .map((src) => `<img src="${src}">`)
    .join('')
  const opened: string[] = []
  const result = await bundleHtmlAssets(html, 'index.html', async (path) => {
    opened.push(path)
    return null
  })
  expect(result.content).toBe(html)
  expect(opened).toEqual([])
  expect(result.omitted.has('../a.png')).toBe(true)
})

it('terminates cyclic CSS imports and reports files that cannot be included', async () => {
  const r = await bundleHtmlAssets(
    '<link rel=stylesheet href="a.css"><video src="large.mp4"></video>',
    'index.html',
    async (path) => (path === 'a.css' ? new TextEncoder().encode('@import url(./a.css);') : null)
  )
  expect(r.omitted).toEqual(new Set(['./a.css', 'large.mp4']))
  expect(r.content).toContain('data:text/css;base64,')
})
