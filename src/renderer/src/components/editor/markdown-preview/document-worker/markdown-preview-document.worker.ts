import {
  ensurePierreHighlightsLoaded,
  isPierreHighlightsReady
} from '@/lib/syntax-highlighting/pierre-highlights-loader'
import type {
  MarkdownPreviewWorkerRequest,
  MarkdownPreviewWorkerResult
} from './markdown-preview-document-types'

// Stay well under MARKDOWN_PREVIEW_WORKER_TIMEOUT_MS (15 s) so a stalled WASM fetch degrades to plain text instead of timing out the preview.
const HIGHLIGHTER_WAIT_TIMEOUT_MS = 5_000

const send = (result: MarkdownPreviewWorkerResult): void => self.postMessage(result)
// Register onmessage synchronously before loading the engine; top-level await in a module worker drops earlier messages in Chromium.
const enginePromise = import('./markdown-preview-document-engine').then(
  ({ MarkdownPreviewDocumentEngine }) => new MarkdownPreviewDocumentEngine()
)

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
  try {
    const engine = await enginePromise
    switch (request.type) {
      case 'load':
        send({
          id: request.id,
          type: 'loaded',
          document: engine.load(request.content, { useCssHighlights: request.useCssHighlights })
        })
        break
      case 'blocks':
        if (
          !engine.usesCssHighlights() &&
          !isPierreHighlightsReady() &&
          engine.hasCodeBlocks(request.indices)
        ) {
          await waitForHighlightsBriefly()
        }
        send({ id: request.id, type: 'blocks', blocks: engine.blocks(request.indices) })
        break
      case 'search': {
        const result = await engine.search(request.query, request.matchCase)
        if (result) {
          send({ id: request.id, type: 'search', ...result })
        }
        break
      }
      case 'cancel-search':
        engine.cancelSearch()
        break
    }
  } catch (error) {
    send({
      id: request.id,
      type: 'error',
      message: error instanceof Error ? error.message : 'Preview processing failed.'
    })
  }
}
