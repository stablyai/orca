// @vitest-environment happy-dom
// Guards STA-25618 (regression from #62418): cold WASM highlighter load must not re-parse prose-only MarkdownPreviewBody instances.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Components } from 'react-markdown'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const realFetch = globalThis.fetch
let root: Root | null = null

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(async () => {
  try {
    await act(async () => root?.unmount())
  } finally {
    root = null
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.resetModules()
    document.body.replaceChildren()
  }
})

describe('MarkdownPreviewBody cold highlighter load', () => {
  it('re-renders and highlights only bodies with highlightable code when WASM becomes ready', async () => {
    let releaseWasmFetch!: () => void
    const wasmFetchGate = new Promise<void>((resolve) => {
      releaseWasmFetch = resolve
    })
    let wasmFetches = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        wasmFetches += 1
        await wasmFetchGate
        return realFetch(input, init)
      })
    )

    const [{ MarkdownPreviewBody }, loader] = await Promise.all([
      import('./MarkdownPreviewBody'),
      import('@/lib/syntax-highlighting/pierre-highlights-loader')
    ])

    expect(loader.isPierreHighlightsReady()).toBe(false)

    const proseCount = 24
    let proseParagraphRenders = 0
    let fencedCodeRenders = 0
    let htmlPreCodeRenders = 0

    const proseComponents: Components = {
      p({ children }) {
        proseParagraphRenders += 1
        return <p>{children}</p>
      }
    }
    const fencedComponents: Components = {
      code({ children, className }) {
        fencedCodeRenders += 1
        return <code className={className}>{children}</code>
      }
    }
    const htmlPreComponents: Components = {
      code({ children, className }) {
        htmlPreCodeRenders += 1
        return <code className={className}>{children}</code>
      }
    }

    const proseItems = Array.from(
      { length: proseCount },
      (_, index) => `Paragraph ${index} with **bold**, \`inline()\`, and $a_${index}^2$.`
    )
    const fencedContent = '```ts\nconst answer: number = 42\n```'
    const htmlPreContent = '<pre><code class="language-ts">const flag = true</code></pre>'

    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)

    await act(async () => {
      root!.render(
        <div>
          {proseItems.map((content, index) => (
            <div key={index} data-kind="prose">
              <MarkdownPreviewBody content={content} components={proseComponents} />
            </div>
          ))}
          <div data-kind="fenced">
            <MarkdownPreviewBody content={fencedContent} components={fencedComponents} />
          </div>
          <div data-kind="html-pre">
            <MarkdownPreviewBody content={htmlPreContent} components={htmlPreComponents} />
          </div>
        </div>
      )
    })

    expect(wasmFetches).toBe(1)
    expect(loader.isPierreHighlightsReady()).toBe(false)
    expect(proseParagraphRenders).toBe(24)
    expect(fencedCodeRenders).toBe(1)
    expect(htmlPreCodeRenders).toBe(1)
    expect(host.querySelector('[data-kind="fenced"] span.orca-hl')).toBeNull()
    expect(host.querySelector('[data-kind="html-pre"] span.orca-hl')).toBeNull()

    await act(async () => {
      releaseWasmFetch()
      await loader.ensurePierreHighlightsLoaded()
    })

    expect(loader.isPierreHighlightsReady()).toBe(true)
    expect(proseParagraphRenders).toBe(24)
    expect(fencedCodeRenders).toBe(2)
    expect(htmlPreCodeRenders).toBe(2)
    expect(host.querySelector('[data-kind="fenced"] span.orca-hl')?.textContent).toBe('const ')
    expect(host.querySelector('[data-kind="html-pre"] span.orca-hl')?.textContent).toBe('const ')
  })
})
