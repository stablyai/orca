import { afterEach, describe, expect, it, vi } from 'vitest'

const realFetch = globalThis.fetch

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('pierre-highlights-loader', () => {
  it('imports editor, preview, and chat highlighting modules without fetching WASM', async () => {
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchSpy)

    const [{ getMarkdownRichModeUnsupportedReason }, markdownCode, plugins, chatSyntax] =
      await Promise.all([
        import('../../components/editor/markdown/render-mode/markdown-rich-mode'),
        import('../markdown/markdown-code-highlight'),
        import('../../components/editor/markdown-preview/render-tree/markdown-preview-plugins'),
        import('./syntax-highlighter')
      ])

    expect(getMarkdownRichModeUnsupportedReason('# Title\n\nPlain paragraph')).toBeNull()
    expect(markdownCode.highlightMarkdownCodeSpans('plain', 'hello')).toBeNull()
    expect(plugins.MARKDOWN_REHYPE_PLUGINS.length).toBeGreaterThan(0)
    expect(chatSyntax.loadedSyntaxHighlighter('ts')).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('falls back to plain text on a failed load and highlights after a later retry succeeds', async () => {
    let attempts = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input, init) => {
        attempts += 1
        if (attempts === 1) {
          return Promise.resolve(new Response('Service Unavailable', { status: 503 }))
        }
        return realFetch(input, init)
      })
    )

    const loader = await import('./pierre-highlights-loader')
    const markdownCode = await import('../markdown/markdown-code-highlight')

    const onReady = vi.fn()
    loader.subscribePierreHighlightsReady(onReady)

    expect(markdownCode.highlightMarkdownCodeSpans('ts', 'const x: number = 1')).toBeNull()
    await expect(loader.ensurePierreHighlightsLoaded()).rejects.toThrow(
      /Failed to load syntax highlighter WASM \(503\)/
    )
    expect(loader.isPierreHighlightsReady()).toBe(false)
    expect(onReady).not.toHaveBeenCalled()

    // A later highlight kicks off a fresh fetch and succeeds once compiled.
    expect(markdownCode.highlightMarkdownCodeSpans('ts', 'const x: number = 1')).toBeNull()
    await loader.ensurePierreHighlightsLoaded()

    expect(attempts).toBe(2)
    expect(loader.isPierreHighlightsReady()).toBe(true)
    expect(onReady).toHaveBeenCalledTimes(1)

    const spans = markdownCode.highlightMarkdownCodeSpans('ts', 'const x: number = 1')
    expect(spans?.[0]).toEqual({
      text: 'const ',
      style: '--orca-hl-light:#0000ff;--orca-hl-dark:#569cd6'
    })
    expect(spans?.map((span) => span.text).join('')).toBe('const x: number = 1')
  })

  it('aborts and times out a stalled load, then succeeds on retry', async () => {
    vi.useFakeTimers()
    let attempts = 0
    let stalledSignal: AbortSignal | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input, init) => {
        attempts += 1
        if (attempts === 1) {
          stalledSignal = init?.signal ?? undefined
          return new Promise<Response>(() => {})
        }
        return realFetch(input, init)
      })
    )

    const loader = await import('./pierre-highlights-loader')
    const markdownCode = await import('../markdown/markdown-code-highlight')

    const firstAttempt = loader.ensurePierreHighlightsLoaded().then(
      () => null,
      (error: unknown) => error
    )
    // Concurrent highlight reuses the in-flight attempt instead of fanning out fetches.
    expect(markdownCode.highlightMarkdownCodeSpans('ts', 'const y = 2')).toBeNull()
    expect(attempts).toBe(1)

    await vi.advanceTimersByTimeAsync(15_000)
    const timeoutError = await firstAttempt
    expect(timeoutError).toBeInstanceOf(Error)
    expect(timeoutError instanceof Error ? timeoutError.message : '').toMatch(
      /Timed out loading syntax highlighter WASM/
    )
    expect(stalledSignal?.aborted).toBe(true)
    expect(loader.isPierreHighlightsReady()).toBe(false)

    await loader.ensurePierreHighlightsLoaded()
    expect(attempts).toBe(2)
    expect(loader.isPierreHighlightsReady()).toBe(true)

    const spans = markdownCode.highlightMarkdownCodeSpans('ts', 'const y = 2')
    expect(spans?.[0]).toEqual({
      text: 'const ',
      style: '--orca-hl-light:#0000ff;--orca-hl-dark:#569cd6'
    })
  })

  it('allows chat syntax highlighting to recover after a transient WASM fetch failure', async () => {
    vi.useFakeTimers()
    let attempts = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input, init) => {
        attempts += 1
        if (attempts === 1) {
          return Promise.resolve(new Response('Service Unavailable', { status: 503 }))
        }
        return realFetch(input, init)
      })
    )

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const chatSyntax = await import('./syntax-highlighter')
      await expect(chatSyntax.loadSyntaxLanguage('ts')).resolves.toBe('failed')
      expect(chatSyntax.loadedSyntaxHighlighter('ts')).toBeNull()

      vi.advanceTimersByTime(2_000)
      await expect(chatSyntax.loadSyntaxLanguage('ts')).resolves.toBe('ready')
      expect(attempts).toBe(2)

      const highlighter = chatSyntax.loadedSyntaxHighlighter('ts')
      const result = highlighter?.('const x = 1', 'dark')
      expect(result?.outcome).toBe('ok')
      expect(result?.lines[0]?.[0]).toEqual({
        content: 'const ',
        offset: 0,
        color: '#569cd6',
        fontStyle: 0
      })
      expect(result?.lines[0]?.[3]).toEqual({
        content: '1',
        offset: 10,
        color: '#b5cea8',
        fontStyle: 0
      })
    } finally {
      warnSpy.mockRestore()
    }
  })
})
