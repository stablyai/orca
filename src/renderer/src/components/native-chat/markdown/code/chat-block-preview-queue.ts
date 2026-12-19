import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import type { ChatBlockPreview } from './plugin-chat-block'

const slots = new PrioritySemaphore(2)

export function requestChatBlockPreview(
  pluginKey: string,
  language: string,
  source: string,
  dark: boolean,
  onPreview: (value: ChatBlockPreview) => void
): () => void {
  const controller = new AbortController()
  const { signal } = controller
  const run = async (): Promise<void> => {
    const release = await slots.acquire(0, signal)
    const timer = setTimeout(() => controller.abort(), 2000)
    let worker: Worker | undefined
    try {
      if (signal.aborted) {
        return
      }
      // IPC reads cannot be cancelled. Keep the slot until the read settles, even after timeout.
      const module = await window.api?.plugins?.readChatBlock?.({ pluginKey, language })
      if (!module || signal.aborted) {
        return
      }
      worker = new Worker(new URL('./plugin-chat-block.worker.ts', import.meta.url), {
        type: 'module'
      })
      const { promise, resolve } = Promise.withResolvers<ChatBlockPreview | null>()
      signal.onabort = () => resolve(null)
      worker.onmessage = ({ data }) => resolve(data)
      worker.onerror = () => resolve(null)
      worker.postMessage({ module, source, language, dark })
      const preview = await promise
      if (preview && !signal.aborted) {
        onPreview(preview)
      }
    } finally {
      clearTimeout(timer)
      signal.onabort = null
      worker?.terminate()
      release()
    }
  }
  // The original code stays visible if loading fails or a queued request is cancelled.
  void run().catch(() => null)
  return () => controller.abort()
}
