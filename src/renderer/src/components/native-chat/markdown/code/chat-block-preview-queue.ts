import type { ChatBlockPreview } from './plugin-chat-block'

// At most two active readers/workers even when a long conversation is restored at once.
const pending = new Set<() => void>()
let active = 0

function pump(): void {
  for (const start of pending) {
    if (active >= 2) {
      break
    }
    pending.delete(start)
    active++
    start()
  }
}

export function requestChatBlockPreview(
  pluginKey: string,
  language: string,
  source: string,
  dark: boolean,
  onPreview: (value: ChatBlockPreview) => void
): () => void {
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let done = false
  const finish = (preview?: ChatBlockPreview): void => {
    if (done) {
      return
    }
    done = true
    clearTimeout(timer)
    worker?.terminate()
    if (!pending.delete(start)) {
      active--
    }
    pump()
    if (preview) {
      onPreview(preview)
    }
  }
  const load = async (): Promise<void> => {
    const module = await window.api?.plugins?.readChatBlock?.({ pluginKey, language })
    if (done || !module) {
      return finish()
    }
    worker = new Worker(new URL('./plugin-chat-block.worker.ts', import.meta.url), {
      type: 'module'
    })
    worker.onmessage = ({ data }) => finish(data)
    worker.onerror = () => finish()
    worker.postMessage({ module, source, language, dark })
  }
  const start = (): void => {
    timer = setTimeout(() => finish(), 2000)
    void load().catch(() => finish())
  }
  pending.add(start)
  pump()
  return () => finish()
}
