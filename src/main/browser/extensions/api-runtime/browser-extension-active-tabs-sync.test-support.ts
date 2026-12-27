import {
  decodeBrowserExtensionWireJson,
  encodeBrowserExtensionWireJson
} from '../../../../shared/browser/extensions/browser-extension-worker-api'
import { getBrowserExtensionWorkerToken } from './browser-extension-worker-api-host'

export function makeWorkerTestSession(
  name: string,
  extensionIds: readonly string[]
): Electron.Session {
  const byId = new Map(extensionIds.map((id) => [id, { id, manifest: {} }]))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Electron.Session stub for stateBySession Map and worker auth.
  return {
    name,
    extensions: { getExtension: (id: string) => byId.get(id) ?? null }
  } as unknown as Electron.Session
}

export function makeWorkerProtocolRequest(
  url: string,
  extensionId: string,
  extra?: Record<string, unknown>
): Request {
  const token = getBrowserExtensionWorkerToken(extensionId)
  const request = new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: encodeBrowserExtensionWireJson({ token, ...extra })
  })
  Object.defineProperty(request, 'initiatorOrigin', {
    value: `chrome-extension://${extensionId}`,
    configurable: true
  })
  return request
}

export function createWorkerStreamCollector(body: ReadableStream<Uint8Array>): {
  take: () => Promise<unknown[]>
  cancel: () => Promise<void>
} {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const events: unknown[] = []
  let buffered = ''
  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          return
        }
        buffered += decoder.decode(value, { stream: true })
        let newline = buffered.indexOf('\n')
        while (newline >= 0) {
          if (newline > 0) {
            events.push(decodeBrowserExtensionWireJson(buffered.slice(0, newline)))
          }
          buffered = buffered.slice(newline + 1)
          newline = buffered.indexOf('\n')
        }
      }
    } catch {
      // Stream cancelled.
    }
  })()
  return {
    take: async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      return events.splice(0)
    },
    cancel: async () => {
      await reader.cancel()
      await pump
    }
  }
}
