import { ensurePierreHighlightsLoaded } from '@/lib/syntax-highlighting/pierre-highlights-loader'
import type {
  MarkdownPreviewWorkerRequest,
  MarkdownPreviewWorkerResult
} from './markdown-preview-document-types'

const send = (result: MarkdownPreviewWorkerResult): void => self.postMessage(result)
// Register onmessage synchronously before loading the engine; top-level await in a module worker drops earlier messages in Chromium.
const enginePromise = import('./markdown-preview-document-engine').then(
  ({ MarkdownPreviewDocumentEngine }) => new MarkdownPreviewDocumentEngine()
)

self.onmessage = async (event: MessageEvent<MarkdownPreviewWorkerRequest>): Promise<void> => {
  const request = event.data
  try {
    const engine = await enginePromise
    switch (request.type) {
      case 'load':
        send({ id: request.id, type: 'loaded', document: engine.load(request.content) })
        break
      case 'blocks':
        if (engine.hasCodeBlocks(request.indices)) {
          await ensurePierreHighlightsLoaded().catch(() => {})
        }
        send({ id: request.id, type: 'blocks', blocks: engine.blocks(request.indices) })
        break
      case 'search': {
        const result = await engine.search(request.query)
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
