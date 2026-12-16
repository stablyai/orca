import type { Session } from 'electron'
import { openHiddenHelperWindow } from '../hidden-helper-window'
import { acquireElectronDebugger } from '../cdp/debugger/electron-debugger-lease'
import {
  isBrowserCookieShuttingDown,
  registerActiveCookieDebuggerStore
} from './session-restore/browser-cookie-shutdown-signal'

export type CookieClearDebugger = {
  sendCommand: (method: string, params?: Record<string, unknown>) => Promise<unknown>
}

type CookieClearSession = {
  debugger: CookieClearDebugger
  dispose: () => void
}

const COOKIE_COMMAND_DEADLINE_MS = 10_000

/** Thrown when the underlying CDP helper session dies or times out, invalidating further writes. */
export class CookieSessionFatalError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CookieSessionFatalError'
  }
}

export function isFatalCookieStoreError(err: unknown): boolean {
  if (err instanceof CookieSessionFatalError) {
    return true
  }
  const message = err instanceof Error ? err.message : String(err)
  return /debugger is not attached|target closed|webcontents.*destroyed/i.test(message)
}

async function attachCookieClearSession(
  targetSession: Session,
  signal: AbortSignal
): Promise<CookieClearSession> {
  if (isBrowserCookieShuttingDown()) {
    throw new CookieSessionFatalError('Cookie session is shutting down')
  }
  signal.throwIfAborted()
  // A dedicated target can be retired without closing a user's tab or another debugger lease.
  const window = openHiddenHelperWindow(targetSession)
  let retired = false
  const retire = () => {
    if (!retired) {
      retired = true
      window.destroy()
    }
  }
  signal.addEventListener('abort', retire, { once: true })
  try {
    await window.loadURL('data:text/html,<!doctype html><title>cookie-clear</title>')
    signal.throwIfAborted()
    const contents = window.webContents
    if (contents.isDestroyed()) {
      throw new CookieSessionFatalError('Could not attach to the cookie session')
    }
    const lease = acquireElectronDebugger(contents)
    return {
      debugger: contents.debugger,
      dispose: () => {
        signal.removeEventListener('abort', retire)
        try {
          lease.release()
        } finally {
          retire()
        }
      }
    }
  } catch (error) {
    signal.removeEventListener('abort', retire)
    retire()
    throw error
  }
}

export function openCookieDebuggerSession(
  targetSession: Session,
  options?: { signal?: AbortSignal }
) {
  let attached: CookieClearSession | null = null
  let pendingAttach: Promise<CookieClearSession> | null = null
  const operationSignal = options?.signal
  let disposed = isBrowserCookieShuttingDown() || operationSignal?.aborted === true
  const retirement = new AbortController()
  let unregisterShutdown: (() => void) | null = null
  const dispose = () => {
    disposed = true
    unregisterShutdown?.()
    unregisterShutdown = null
    operationSignal?.removeEventListener('abort', dispose)
    try {
      attached?.dispose()
    } finally {
      attached = null
      retirement.abort()
    }
  }
  if (disposed) {
    retirement.abort()
  } else {
    unregisterShutdown = registerActiveCookieDebuggerStore(dispose)
    operationSignal?.addEventListener('abort', dispose, { once: true })
  }
  const bounded = async <T>(operation: () => Promise<T>): Promise<T> => {
    if (disposed || isBrowserCookieShuttingDown() || retirement.signal.aborted) {
      throw new CookieSessionFatalError('Cookie clear store was disposed')
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new CookieSessionFatalError('Cookie clear store was disposed'))
          retirement.signal.addEventListener('abort', onAbort, { once: true })
          timer = setTimeout(() => {
            // Destroy/detach synchronously before allowing the mutation lock to be released.
            dispose()
            reject(new CookieSessionFatalError('Cookie session command timed out'))
          }, COOKIE_COMMAND_DEADLINE_MS)
        })
      ])
    } finally {
      clearTimeout(timer)
      if (onAbort) {
        retirement.signal.removeEventListener('abort', onAbort)
      }
    }
  }
  const attach = async () => {
    if (disposed || isBrowserCookieShuttingDown()) {
      throw new CookieSessionFatalError('Cookie clear store was disposed')
    }
    if (attached) {
      return attached
    }
    if (pendingAttach) {
      return pendingAttach
    }
    const pending = bounded(() => attachCookieClearSession(targetSession, retirement.signal))
      .then((session) => {
        if (disposed || isBrowserCookieShuttingDown()) {
          session.dispose()
          throw new CookieSessionFatalError(
            'Cookie clear store was disposed during debugger attachment'
          )
        }
        attached = {
          dispose: session.dispose,
          debugger: {
            sendCommand: (method, params) =>
              bounded(() => session.debugger.sendCommand(method, params))
          }
        }
        return attached
      })
      .catch((cause: unknown) => {
        if (cause instanceof CookieSessionFatalError) {
          throw cause
        }
        throw new CookieSessionFatalError('Could not start the cookie debugger session', { cause })
      })
    pendingAttach = pending
    try {
      return await pending
    } finally {
      if (pendingAttach === pending) {
        pendingAttach = null
      }
    }
  }
  return { attach, dispose }
}
