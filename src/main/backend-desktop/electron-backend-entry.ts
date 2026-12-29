import { net } from 'electron'
import { setDesktopRequest } from '../backend/backend-entry'

// Only this entry can import Electron. The core never receives the session or a cookie-capable client.
setDesktopRequest((options) =>
  net.request({
    ...options,
    credentials: 'omit',
    cache: 'no-store'
  })
)

if (import.meta.env.MODE === 'e2e' && process.env.ORCA_STARTUP_DIAGNOSTICS === '1') {
  // The desktop test can inspect main's module cache directly, but the core has its own.
  const callers = new Map<string, string>()
  process.getBuiltinModule('node:module').registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context)
      if (result.url.includes('/packed-backend-') && context.parentURL) {
        callers.set(result.url, context.parentURL)
      }
      return result
    },
    load(url, context, nextLoad) {
      const caller = callers.get(url)
      if (caller) {
        console.warn(
          `[startup] core-load ${url.split('/').at(-1)} from ${caller.split('/').at(-1)}`
        )
      }
      return nextLoad(url, context)
    }
  })
}
