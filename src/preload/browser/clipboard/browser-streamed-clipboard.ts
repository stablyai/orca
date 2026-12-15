import type { ContextBridge, IpcRenderer } from 'electron'
import {
  isStreamedBrowserClipboardTextWithinLimit,
  STREAMED_BROWSER_CLIPBOARD_ACK_CHANNEL,
  STREAMED_BROWSER_CLIPBOARD_CHANNEL,
  STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL,
  STREAMED_BROWSER_CLIPBOARD_MAX_BYTES
} from '../../../shared/browser/guest-lifecycle/browser-streamed-clipboard'

type Result = 'captured' | 'rejected' | 'unhandled'
const IPC_WINDOW_MS = 250
const MAX_IPC_PER_TURN = 4
const MAX_IPC_PER_WINDOW = 32

function hasClipboardWritePolicy(doc: object): boolean {
  for (const key of ['featurePolicy', 'permissionsPolicy'] as const) {
    const p: unknown = key in doc ? Reflect.get(doc, key) : null
    const fn: unknown =
      typeof p === 'object' && p !== null && 'allowsFeature' in p
        ? Reflect.get(p, 'allowsFeature')
        : null
    if (typeof fn === 'function') {
      return Reflect.apply(fn, p, ['clipboard-write']) === true
    }
  }
  return false
}

/** Runs serialized in the page's main world so copy buttons deliver text to the remote viewer. */
function installClipboardWriteCapture(
  isEligible: () => boolean,
  captureText: (text: string | null, token?: number) => Promise<Result>,
  probeCapture: () => Promise<number | null>,
  maxBytes: number
): void {
  const clip = navigator.clipboard
  if (!clip) {
    return
  }
  const Ctor = typeof Clipboard === 'function' ? Clipboard : null
  const DomErr = DOMException
  const Prom = Promise
  const apply = Reflect.apply
  const get = Reflect.get
  const concat = String.prototype.concat
  const { isArray } = Array
  const includes = Array.prototype.includes
  const getType = typeof ClipboardItem === 'function' ? ClipboardItem.prototype.getType : null
  const blobText = typeof Blob === 'function' ? Blob.prototype.text : null
  const proto = Ctor?.prototype
  const origWriteText = clip.writeText
  const origWrite = clip.write
  const isLive = (r: unknown): r is Clipboard => (Ctor ? r instanceof Ctor : r === clip)
  const limitErr = () =>
    new DomErr('Clipboard text exceeds the streamed copy limit.', 'NotAllowedError')
  const patch = (method: 'writeText' | 'write', value: (...a: unknown[]) => Promise<void>) => {
    const target =
      proto &&
      Object.getOwnPropertyDescriptor(proto, method)?.configurable !== false &&
      Object.isExtensible(proto)
        ? proto
        : Object.isExtensible(clip)
          ? clip
          : null
    if (target) {
      try {
        Object.defineProperty(target, method, { configurable: true, writable: true, value })
      } catch {}
    }
  }
  if (typeof origWriteText === 'function') {
    patch('writeText', function writeText(this: Clipboard, ...args: unknown[]): Promise<void> {
      // Unstreamed local tabs skip coercion and fall straight through with native WebIDL semantics.
      if (!isLive(this) || args.length === 0 || !isEligible()) {
        return apply(origWriteText, this, args)
      }
      let text: string
      try {
        text = apply(concat, '', [args[0]])
      } catch (error) {
        return Prom.reject(error)
      }
      return (async () => {
        const r = await captureText(text)
        if (r === 'rejected') {
          throw limitErr()
        }
        if (r !== 'captured') {
          return apply(origWriteText, this, [text])
        }
      })()
    })
  }
  if (typeof origWrite === 'function' && getType && blobText) {
    patch('write', function write(this: Clipboard, ...args: unknown[]): Promise<void> {
      // Unstreamed local tabs skip inspecting args[0] so getters and WebIDL brand checks stay untouched.
      if (!isLive(this) || args.length === 0 || !isEligible()) {
        return apply(origWrite, this, args)
      }
      let first: unknown
      let types: unknown
      try {
        const items = args[0]
        first = isArray(items) && items.length ? items[0] : null
        types =
          typeof first === 'object' && first !== null && 'types' in first
            ? get(first, 'types')
            : null
      } catch (error) {
        return Prom.reject(error)
      }
      if (!isArray(types) || !apply(includes, types, ['text/plain'])) {
        return apply(origWrite, this, args)
      }
      return (async () => {
        const token = await probeCapture()
        if (token === null) {
          return apply(origWrite, this, args)
        }
        const blob = await apply(getType, first, ['text/plain'])
        const over = blob && typeof blob.size === 'number' && blob.size > maxBytes
        const r = await captureText(over ? null : await apply(blobText, blob, []), token)
        if (r === 'rejected') {
          throw limitErr()
        }
        if (r !== 'captured') {
          return apply(origWrite, this, args)
        }
      })()
    })
  }
}

export function installStreamedBrowserClipboard(
  contextBridge: Pick<ContextBridge, 'executeInMainWorld'>,
  ipcRenderer: Pick<IpcRenderer, 'on' | 'invoke' | 'send'>
): void {
  // Deferred until main arms this frame so unstreamed documents never cross into the main world.
  let enabled = false
  let installed = false
  const installBridge = (): void => {
    let turnCalls = 0
    let winStart = 0
    let winCalls = 0
    const allowIpc = (): boolean => {
      if (turnCalls === 0) {
        queueMicrotask(() => {
          turnCalls = 0
        })
      }
      const now = Date.now()
      if (now - winStart >= IPC_WINDOW_MS) {
        winStart = now
        winCalls = 0
      }
      return turnCalls < MAX_IPC_PER_TURN && winCalls < MAX_IPC_PER_WINDOW
        ? ((turnCalls += 1), (winCalls += 1), true)
        : false
    }
    const isEligible = (): boolean =>
      enabled &&
      window.isSecureContext &&
      navigator.userActivation.isActive &&
      hasClipboardWritePolicy(document)
    const send = async (payload: unknown): Promise<unknown> => {
      if (!isEligible() || !allowIpc()) {
        return 'unhandled'
      }
      try {
        return await ipcRenderer.invoke(STREAMED_BROWSER_CLIPBOARD_CHANNEL, payload)
      } catch {
        return 'unhandled'
      }
    }
    const probeCapture = async (): Promise<number | null> => {
      const r = await send({ probe: true })
      return typeof r === 'number' ? r : null
    }
    const captureText = async (text: string | null, token?: number): Promise<Result> => {
      const v =
        typeof text === 'string' && isStreamedBrowserClipboardTextWithinLimit(text) ? text : null
      const r = await send(token === undefined ? v : { text: v, token })
      return r === 'captured' || r === 'rejected' ? r : 'unhandled'
    }
    contextBridge.executeInMainWorld({
      func: installClipboardWriteCapture,
      args: [isEligible, captureText, probeCapture, STREAMED_BROWSER_CLIPBOARD_MAX_BYTES]
    })
  }
  ipcRenderer.on(
    STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL,
    (_e, next: unknown, ackId?: unknown) => {
      enabled = next === true
      if (enabled && !installed && window.isSecureContext) {
        installed = true
        try {
          installBridge()
        } catch {
          // Best-effort: ignore locked-down or tearing-down documents.
        }
      }
      // Sent after the bridge is in place, so a waiting cold first key can capture.
      if (typeof ackId === 'number') {
        ipcRenderer.send(STREAMED_BROWSER_CLIPBOARD_ACK_CHANNEL, ackId)
      }
    }
  )
}
