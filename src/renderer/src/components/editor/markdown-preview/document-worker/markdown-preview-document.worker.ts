import {
  ensurePierreHighlightsLoaded,
  isPierreHighlightsReady
} from '@/lib/syntax-highlighting/pierre-highlights-loader'
import type { MarkdownPreviewDocumentEngine } from './markdown-preview-document-engine'
import type {
  MarkdownPreviewWorkerRequest,
  MarkdownPreviewWorkerResult
} from './markdown-preview-document-types'

// Stay well under MARKDOWN_PREVIEW_WORKER_TIMEOUT_MS (15 s) so a stalled WASM fetch degrades to plain text instead of timing out the preview.
const HIGHLIGHTER_WAIT_TIMEOUT_MS = 5_000

const send = (result: MarkdownPreviewWorkerResult): void => self.postMessage(result)
// Register onmessage synchronously before loading the engine; top-level await in a module worker drops earlier messages in Chromium.
const engineModulePromise = import('./markdown-preview-document-engine')
// Keyed by docId so multiple open/refreshing Markdown previews share one worker and one @pierre/highlights WASM instance.
const engines = new Map<number, MarkdownPreviewDocumentEngine>()

function waitForHighlightsBriefly(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    ensurePierreHighlightsLoaded().catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, HIGHLIGHTER_WAIT_TIMEOUT_MS)
    })
  ]).finally(() => {
    clearTimeout(timer)
  })
}

self.onmessage = async (event: MessageEvent<MarkdownPreviewWorkerRequest>): Promise<void> => {
  const request = event.data
  const docId = request.docId ?? 0
  try {
    if (request.type === 'dispose') {
      const existing = engines.get(docId)
      existing?.cancelSearch()
      engines.delete(docId)
      return
    }
    const { MarkdownPreviewDocumentEngine } = await engineModulePromise
    switch (request.type) {
      case 'load': {
        engines.get(docId)?.cancelSearch()
        const engine = new MarkdownPreviewDocumentEngine()
        engines.set(docId, engine)
        send({
          id: request.id,
          docId,
          type: 'loaded',
          document: engine.load(request.content, { useCssHighlights: request.useCssHighlights })
        })
        break
      }
      case 'blocks': {
        const engine = engines.get(docId)
        if (!engine) {
          return
        }
        if (
          !engine.usesCssHighlights() &&
          !isPierreHighlightsReady() &&
          engine.hasCodeBlocks(request.indices)
        ) {
          await waitForHighlightsBriefly()
        }
        if (engines.get(docId) !== engine) {
          return
        }
        send({ id: request.id, docId, type: 'blocks', blocks: engine.blocks(request.indices) })
        break
      }
      case 'search': {
        const engine = engines.get(docId)
        if (!engine) {
          return
        }
        const result = await engine.search(request.query)
        if (result && engines.get(docId) === engine) {
          send({ id: request.id, docId, type: 'search', ...result })
        }
        break
      }
      case 'cancel-search':
        engines.get(docId)?.cancelSearch()
        break
    }
  } catch (error) {
    send({
      id: request.id,
      docId,
      type: 'error',
      message: error instanceof Error ? error.message : 'Preview processing failed.'
    })
  }
}
