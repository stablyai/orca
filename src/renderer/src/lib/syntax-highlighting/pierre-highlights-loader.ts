import { init } from '@pierre/highlights/core'
import highlightsWasmUrl from '@pierre/highlights/highlights.wasm?url'

const LOAD_TIMEOUT_MS = 15_000

let ready = false
let loadPromise: Promise<void> | null = null
const readyListeners = new Set<() => void>()

export function isPierreHighlightsReady(): boolean {
  return ready
}

export function subscribePierreHighlightsReady(listener: () => void): () => void {
  if (ready) {
    return () => {}
  }
  readyListeners.add(listener)
  return () => {
    readyListeners.delete(listener)
  }
}

async function fetchWasmBytes(url: string): Promise<ArrayBuffer> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutError = new Error(
    `Timed out loading syntax highlighter WASM after ${LOAD_TIMEOUT_MS}ms`
  )
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(timeoutError)
      reject(timeoutError)
    }, LOAD_TIMEOUT_MS)
  })
  try {
    const response = await Promise.race([fetch(url, { signal: controller.signal }), timeoutPromise])
    if (!response.ok) {
      throw new Error(`Failed to load syntax highlighter WASM (${response.status})`)
    }
    return await Promise.race([response.arrayBuffer(), timeoutPromise])
  } finally {
    clearTimeout(timer)
  }
}

export function ensurePierreHighlightsLoaded(): Promise<void> {
  if (ready) {
    return Promise.resolve()
  }
  loadPromise ??= fetchWasmBytes(highlightsWasmUrl)
    .then((bytes) => WebAssembly.compile(bytes))
    .then((module) => {
      init(module)
      ready = true
      const listeners = [...readyListeners]
      readyListeners.clear()
      for (const listener of listeners) {
        try {
          listener()
        } catch (error) {
          console.error('[pierre-highlights] ready listener failed', error)
        }
      }
    })
    .catch((error: unknown) => {
      if (!ready) {
        loadPromise = null
      }
      throw error
    })
  return loadPromise
}
