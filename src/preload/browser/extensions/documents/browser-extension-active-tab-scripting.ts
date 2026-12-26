import type { BrowserExtensionMainWorldBridge } from '../api/browser-extension-main-world'
type ApiObject = Record<string, unknown>
type ExtensionCallable = (...args: unknown[]) => unknown
// Falls back to main's activeTab scripting handler when Electron rejects for missing host permissions. Self-contained for executeInMainWorld.
export function installBrowserExtensionActiveTabScripting(
  bridge: BrowserExtensionMainWorldBridge,
  firstDiscardedTabId: number
): void {
  const isObj = (v: unknown): v is ApiObject => v !== null && typeof v === 'object'
  const isFn = (v: unknown): v is ExtensionCallable => typeof v === 'function'
  const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e))
  const root: { chrome?: unknown; browser?: unknown } = globalThis
  const runtime = isObj(root.chrome) && isObj(root.chrome.runtime) ? root.chrome.runtime : null
  if (!isObj(root.chrome) || !runtime) {
    return
  }
  const serialize = (method: string, raw: unknown): ApiObject | null => {
    if (
      !isObj(raw) ||
      !isObj(raw.target) ||
      typeof raw.target.tabId !== 'number' ||
      raw.target.tabId >= firstDiscardedTabId ||
      (method === 'executeScript' && raw.func !== undefined && !isFn(raw.func))
    ) {
      return null
    }
    const { func, ...rest } = raw
    return method === 'executeScript' && isFn(func)
      ? { ...rest, funcSource: Function.prototype.toString.call(func) }
      : rest
  }
  const wrapped = new Set<unknown>()
  const wrapMethod = (owner: ApiObject, name: string): void => {
    const inner = owner[name]
    if (!isFn(inner) || wrapped.has(inner)) {
      return
    }
    const replacement = function orcaActiveTabScripting(...input: unknown[]): unknown {
      const args = [...input]
      while (args.length > 0 && args.at(-1) === undefined) {
        args.pop()
      }
      const last = args.at(-1)
      const cb = isFn(last) ? (args.pop(), last) : undefined
      const promise = new Promise<unknown>((resolve, reject) => {
        try {
          inner.call(owner, ...args, (res: unknown) =>
            isObj(runtime.lastError)
              ? reject(new Error(String(runtime.lastError.message ?? 'Extension API error')))
              : resolve(res)
          )
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      }).catch(async (nativeError: unknown) => {
        const msg = errMsg(nativeError)
        const payload =
          msg.includes('Cannot access contents of ') ||
          msg.includes('Extension manifest must request permission')
            ? serialize(name, args[0])
            : null
        if (!payload) {
          throw nativeError
        }
        const reply = await bridge.call('scripting', name, [payload])
        if (!reply.ok) {
          throw new Error(reply.error)
        }
        return reply.value
      })
      if (!cb) {
        return promise
      }
      void promise.then(
        (val) => (val === undefined ? cb() : cb(val)),
        (err: unknown) => {
          const ok = Reflect.defineProperty(runtime, 'lastError', {
            configurable: true,
            value: { message: errMsg(err) }
          })
          try {
            cb()
          } finally {
            if (ok) {
              delete runtime.lastError
            }
          }
        }
      )
      return undefined
    }
    wrapped.add(replacement)
    Reflect.defineProperty(owner, name, {
      value: replacement,
      configurable: true,
      enumerable: true,
      writable: true
    })
  }
  for (const api of new Set([root.chrome, root.browser].filter(isObj))) {
    const s = api.scripting
    if (isObj(s)) {
      ;['executeScript', 'insertCSS', 'removeCSS'].forEach((m) => wrapMethod(s, m))
    }
  }
}
