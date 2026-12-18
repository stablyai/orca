import { expect, it } from 'vitest'
import { prepareLocalHtmlArtifact } from './local-html-artifact'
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

it('resolves missing imports and URLs from each captured stylesheet without reading again', async () => {
  const files = new Map([
    ['css/site.css', '@import "./sub/theme.css";'],
    [
      'css/sub/theme.css',
      '@import "./missing.css?theme=dark";a{background:url(../x.png?v=2#sprite)}'
    ]
  ])
  const result = await bundleHtmlAssets(
    '<!doctype html><link rel="stylesheet" href="css/site.css">',
    'index.html',
    async (path) => (files.has(path) ? new TextEncoder().encode(files.get(path)) : null)
  )
  files.clear()
  const content = await result.applyBase?.('https://example.org/demo/')
  expect(content).toMatch(/^<!doctype html><base href="https:\/\/example.org\/demo\/">/)
  const sheet = atob(content!.split('base64,')[1].split('"')[0])
  const nested = atob(sheet.split('base64,')[1].split('"')[0])
  expect(nested).toBe(
    '@import "https://example.org/demo/css/sub/missing.css?theme=dark";a{background:url(https://example.org/demo/css/x.png?v=2#sprite)}'
  )
})

it('offers a base for dynamic-only HTML and inserts it after rewritten start tags', async () => {
  const dynamic = await bundleHtmlAssets(
    '<script>fetch("demo.json")</script>',
    'index.html',
    async () => null
  )
  expect(await dynamic.applyBase?.('https://example.org/')).toMatch(/^<base href=/)
  const page = await bundleHtmlAssets(
    '<html style="background:url(x.png)"><head></head>',
    'index.html',
    async () => new Uint8Array([1])
  )
  expect(await page.applyBase?.('https://example.org/')).toContain(
    'url(data:image/png;base64,AQ==)"><head><base href='
  )
  const existing = await bundleHtmlAssets('<base href="/app/">', 'index.html', async () => null)
  expect(existing.applyBase).toBeUndefined()
})

it('lists a rejected stylesheet’s dependencies only if independently embedded', async () => {
  const link = '<link rel="stylesheet" href="a.css">'
  const read = async (path: string) =>
    path === 'a.css' ? new TextEncoder().encode('a{background:url(x.png)}') : new Uint8Array(190)
  for (const image of ['', '<img src="x.png">']) {
    const tags = link + image
    const html = tags.padEnd(10 * 1024 * 1024 - 400, ' ')
    const result = await bundleHtmlAssets(html, 'index.html', read)
    expect(result.omitted.has('a.css')).toBe(true)
    expect([...result.included]).toEqual(image ? ['x.png'] : [])
  }
})

it.each(['@import"./a.css";@import"./b.css";', '@import "./a.css"; @import "./b.css";'])(
  'tracks both CSS imports in %s',
  async (css) => {
    const result = await bundleHtmlAssets(
      '<link rel=stylesheet href="sheet.css">',
      'index.html',
      async (path) => new TextEncoder().encode(path === 'sheet.css' ? css : 'p{}')
    )
    expect(result.included).toEqual(new Set(['sheet.css', 'a.css', 'b.css']))
    expect(
      atob(result.content.split('base64,')[1].split('"')[0]).match(/data:text\/css;/g)
    ).toHaveLength(2)
  }
)

it('offers the unchanged original when escaping an edited attribute exceeds the content limit', async () => {
  const content = `<img style="background:url(x.png);--extra:${'&'.repeat(100)}">`.padEnd(
    10 * 1024 * 1024 - 200,
    ' '
  )
  const request = {
    sourceKey: '/index.html',
    fileName: 'index.html',
    contentType: 'text/html' as const,
    content
  }
  const result = await prepareLocalHtmlArtifact(
    request,
    request.sourceKey,
    async () => new Uint8Array([1])
  )
  expect('notice' in result && result.assetReview?.originalOnly).toBe(true)
  expect('request' in result && result.request.content === content).toBe(true)
})

it('embeds local srcset candidates alongside data URLs and preserves commas inside URLs', async () => {
  const result = await bundleHtmlAssets(
    '<picture><source srcset="data:image/png;base64,AQ== 1x, graph,large.png 2x, absent.png 3x"><img srcset="x.png,  https://example.org/a,b.jpg 2x"></picture>',
    'index.html',
    async (path) => (path === 'absent.png' ? null : new Uint8Array([2]))
  )
  expect([...result.included]).toEqual(['graph,large.png', 'x.png'])
  expect([...result.omitted]).toEqual(['absent.png'])
  expect(result.content).toBe(
    '<picture><source srcset="data:image/png;base64,AQ== 1x, data:image/png;base64,Ag== 2x, absent.png 3x"><img srcset="data:image/png;base64,Ag==,  https://example.org/a,b.jpg 2x"></picture>'
  )
})

it('keeps an integrity-protected stylesheet external if embedding would change its bytes', async () => {
  const html = '<link rel="stylesheet" href="site.css" integrity="sha256-example">'
  const result = await bundleHtmlAssets(html, 'index.html', async (path) =>
    new TextEncoder().encode(path === 'site.css' ? 'a{background:url(x.png)}' : 'x')
  )
  expect(result.content).toBe(html)
  expect([...result.included]).toEqual([])
  expect([...result.omitted]).toEqual(['site.css'])
})
