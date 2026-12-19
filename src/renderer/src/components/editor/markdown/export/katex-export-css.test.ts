import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectKatexExportCss } from './katex-export-css'
import { buildMarkdownExportHtml } from './markdown-export-html'

function createFakeDoc(styleSheets: unknown[]): Document {
  return {
    baseURI: 'file:///app/out/renderer/index.html',
    styleSheets
  } as unknown as Document
}

describe('collectKatexExportCss', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('inlines KaTeX woff2 fonts, keeps only .katex rules, and drops unfetchable file fonts', async () => {
    const woff2Bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32])
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('KaTeX_Main-Regular.woff2')) {
        return new Response(woff2Bytes, { status: 200 })
      }
      throw new Error('blocked')
    })

    const sheet = {
      href: 'file:///app/out/renderer/assets/katex.css',
      cssRules: [
        { selectorText: 'body', cssText: 'body { counter-reset: katexEqnNo mmlEqnNo; }' },
        { selectorText: '.katex-display', cssText: '.katex-display { display: block; }' },
        {
          cssText:
            '@font-face { font-family: "KaTeX_Main"; src: url("fonts/KaTeX_Main-Regular.woff2") format("woff2"), url("fonts/KaTeX_Main-Regular.woff") format("woff"); }',
          style: {
            getPropertyValue: (prop: string) => (prop === 'font-family' ? '"KaTeX_Main"' : '')
          }
        },
        {
          cssText:
            '@font-face { font-family: "KaTeX_Missing"; src: url("fonts/KaTeX_Missing.woff2") format("woff2"); }',
          style: {
            getPropertyValue: (prop: string) => (prop === 'font-family' ? '"KaTeX_Missing"' : '')
          }
        },
        {
          cssText:
            '@font-face { font-family: "Geist"; src: url("fonts/Geist.woff2") format("woff2"); }',
          style: { getPropertyValue: (prop: string) => (prop === 'font-family' ? '"Geist"' : '') }
        }
      ]
    }

    const css = await collectKatexExportCss(createFakeDoc([sheet]))

    expect(css).toContain('.katex-display { display: block; }')
    expect(css).toContain('url("data:font/woff2;base64,d09GMg==") format("woff2")')
    expect(css).not.toContain('KaTeX_Main-Regular.woff"')
    expect(css).not.toContain('KaTeX_Missing')
    expect(css).not.toContain('counter-reset')
    expect(css).not.toContain('Geist')
  })

  it('escapes closing style tags in extraCss when building export HTML', () => {
    const html = buildMarkdownExportHtml({
      title: 'Math',
      renderedHtml: '<p>x</p>',
      extraCss: '.katex { color: red; } </style><script>alert(1)</script>'
    })

    expect(html).toContain('<\\/style><script>alert(1)</script>')
    expect(html).not.toContain('} </style><script>')
  })
})
