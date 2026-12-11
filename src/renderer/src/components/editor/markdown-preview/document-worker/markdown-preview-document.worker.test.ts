import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkdownPreviewDocumentClient } from './markdown-preview-document-client'
import type {
  MarkdownPreviewWorkerRequest,
  MarkdownPreviewWorkerResult
} from './markdown-preview-document-types'

const realFetch = globalThis.fetch

function createInProcessWorkerHarness() {
  let terminated = false
  const workerScope: {
    onmessage: ((event: MessageEvent<MarkdownPreviewWorkerRequest>) => void) | null
    postMessage: (result: MarkdownPreviewWorkerResult) => void
  } = {
    onmessage: null,
    postMessage(result) {
      if (terminated) {
        return
      }
      queueMicrotask(() => {
        if (!terminated && transport.onmessage) {
          Reflect.apply(transport.onmessage, transport, [
            new MessageEvent('message', { data: result })
          ])
        }
      })
    }
  }

  const transport: Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'> = {
    onmessage: null,
    onerror: null,
    postMessage(request: MarkdownPreviewWorkerRequest) {
      if (terminated) {
        return
      }
      queueMicrotask(() => {
        if (!terminated) {
          workerScope.onmessage?.(new MessageEvent('message', { data: request }))
        }
      })
    },
    terminate() {
      terminated = true
    }
  }

  return { workerScope, transport }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('markdown-preview-document.worker', () => {
  it('returns plain-text blocks before the client timeout when WASM stalls, then highlights on retry', async () => {
    vi.useFakeTimers()
    let fetchCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input, init) => {
        fetchCalls += 1
        if (fetchCalls === 1) {
          return new Promise<Response>(() => {})
        }
        return realFetch(input, init)
      })
    )

    const { workerScope, transport } = createInProcessWorkerHarness()
    vi.stubGlobal('self', workerScope)

    await import('./markdown-preview-document.worker')

    const onFailure = vi.fn()
    const client = new MarkdownPreviewDocumentClient(transport, onFailure)

    const loaded = await client.request({
      type: 'load',
      content: '```ts\nconst answer: number = 42\n```'
    })
    expect(loaded.type).toBe('loaded')
    expect(fetchCalls).toBe(0)

    const blocksPromise = client.request({ type: 'blocks', indices: [0] })
    let resolvedByWorkerBound = false
    const blocksOutcome = blocksPromise.then(
      (value) => {
        resolvedByWorkerBound = true
        return { ok: true as const, value }
      },
      (error: unknown) => ({ ok: false as const, error })
    )

    await vi.advanceTimersByTimeAsync(5_000)
    const arrivedBeforeClientTimeout = resolvedByWorkerBound
    // Advance to the 15 s client/loader deadline: without the worker bound, the client times out first.
    await vi.advanceTimersByTimeAsync(10_000)
    const settled = await blocksOutcome

    expect(onFailure).not.toHaveBeenCalled()
    expect(arrivedBeforeClientTimeout).toBe(true)
    expect(settled.ok).toBe(true)
    if (settled.ok && settled.value.type === 'blocks') {
      const json = JSON.stringify(settled.value.blocks)
      expect(json).toContain('const answer: number = 42')
      expect(json).not.toContain('orca-hl')
    }

    const highlightedResponse = await client.request({ type: 'blocks', indices: [0] })
    expect(highlightedResponse.type).toBe('blocks')
    if (highlightedResponse.type === 'blocks') {
      const json = JSON.stringify(highlightedResponse.blocks)
      expect(json).toContain('orca-hl')
      expect(json).toContain('--orca-hl-light:#0000ff;--orca-hl-dark:#569cd6')
    }
    expect(fetchCalls).toBe(2)

    client.close()
  })
})
