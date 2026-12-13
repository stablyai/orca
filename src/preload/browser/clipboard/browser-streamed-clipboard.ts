import type { ContextBridge, IpcRenderer } from 'electron'
import {
  isStreamedBrowserClipboardTextWithinLimit,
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
    const policy: unknown = key in doc ? Reflect.get(doc, key) : null
    const fn: unknown =
      typeof policy === 'object' && policy !== null && 'allowsFeature' in policy
        ? Reflect.get(policy, 'allowsFeature')
        : null
    if (typeof fn === 'function') {
      return Reflect.apply(fn, policy, ['clipboard-write']) === true
    }
  }
  return false
}

/** Runs serialized in the page's main world so copy buttons deliver text to the remote viewer. */
function installClipboardWriteCapture(
  isEligible: () => boolean,
  captureText: (text: string | null) => Promise<Result>,
  probeCapture: () => Promise<boolean>,
  maxBytes: number
): void {
  const clip = navigator.clipboard
  if (!clip) {
    return
  }
  const Ctor = typeof Clipboard === 'function' ? Clipboard : null
  const DomErr = DOMException
  const Prom = Promise
  const reflectApply = Reflect.apply
  const reflectGet = Reflect.get
  const strConcat = String.prototype.concat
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
        return reflectApply(origWriteText, this, args)
      }
      let text: string
      try {
        text = reflectApply(strConcat, '', [args[0]])
      } catch (error) {
        return Prom.reject(error)
      }
      return (async () => {
        const r = await captureText(text)
        if (r === 'rejected') {
          throw limitErr()
        }
        if (r !== 'captured') {
          return reflectApply(origWriteText, this, [text])
        }
      })()
    })
  }
  if (typeof origWrite === 'function' && getType && blobText) {
    patch('write', function write(this: Clipboard, ...args: unknown[]): Promise<void> {
      // Unstreamed local tabs skip inspecting args[0] so getters and WebIDL brand checks stay untouched.
      if (!isLive(this) || args.length === 0 || !isEligible()) {
        return reflectApply(origWrite, this, args)
      }
      let first: unknown
      let types: unknown
      try {
        const items = args[0]
        first = isArray(items) && items.length ? items[0] : null
        types =
          typeof first === 'object' && first !== null && 'types' in first
            ? reflectGet(first, 'types')
            : null
      } catch (error) {
        return Prom.reject(error)
      }
      if (!isArray(types) || !reflectApply(includes, types, ['text/plain'])) {
        return reflectApply(origWrite, this, args)
      }
      return (async () => {
        if (!(await probeCapture())) {
          return reflectApply(origWrite, this, args)
        }
        const blob = await reflectApply(getType, first, ['text/plain'])
        const over = blob && typeof blob.size === 'number' && blob.size > maxBytes
        const r = await captureText(over ? null : await reflectApply(blobText, blob, []))
        if (r === 'rejected') {
          throw limitErr()
        }
        if (r !== 'captured') {
          return reflectApply(origWrite, this, args)
        }
      })()
    })
  }
}

export function installStreamedBrowserClipboard(
  contextBridge: Pick<ContextBridge, 'executeInMainWorld'>,
  ipcRenderer: Pick<IpcRenderer, 'on' | 'invoke'>
): void {
  // Pushed by main so unstreamed local desktop tabs pay zero IPC on copy clicks.
  let enabled = false
  let turnCalls = 0
  let winStart = 0
  let winCalls = 0
  ipcRenderer.on(STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL, (_e, next: unknown) => {
    enabled = next === true
  })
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
  const probeCapture = async (): Promise<boolean> => (await send({ probe: true })) === 'armed'
  const captureText = async (text: string | null): Promise<Result> => {
    const payload =
      typeof text === 'string' && isStreamedBrowserClipboardTextWithinLimit(text) ? text : null
    const r = await send(payload)
    return r === 'captured' || r === 'rejected' ? r : 'unhandled'
  }
  contextBridge.executeInMainWorld({
    func: installClipboardWriteCapture,
    args: [isEligible, captureText, probeCapture, STREAMED_BROWSER_CLIPBOARD_MAX_BYTES]
  })
}
