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
  process.getBuiltinModule('node:module').registerHooks({
    load(url, context, nextLoad) {
      const name = url.split('/').at(-1)
      if (name?.startsWith('packed-backend-')) {
        console.warn(`[startup] core-load ${name}`)
      }
      return nextLoad(url, context)
    }
  })
}
