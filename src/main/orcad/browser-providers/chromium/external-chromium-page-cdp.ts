import WebSocket from 'ws'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { BrowserError } from '../../../browser/browser-error'
import type { CdpCommandSender } from '../../../browser/cdp/debugger/cdp-command-sender'
import type {
  AgentBrowserTab,
  ExternalChromiumBrowserSession
} from './external-chromium-browser-session'
import type { PageInputSession } from './external-chromium-page-input'

const CDP_COMMAND_TIMEOUT_MS = 10_000
const AgentBrowserCdpUrl = lazyZodSchema(() => z.object({ cdpUrl: z.string() }))
const CdpReply = lazyZodSchema(() =>
  z.object({
    id: z.number(),
    result: z.unknown().optional(),
    error: z.object({ message: z.string().optional() }).optional()
  })
)
const AttachedSession = lazyZodSchema(() => z.object({ sessionId: z.string() }))

export class PageCdpDisconnected extends BrowserError {
  constructor() {
    super('browser_error', 'Browser DevTools connection closed.')
  }
}

export type ExternalChromiumPageCdpOptions = {
  timeoutMs?: number
  tab?: AgentBrowserTab
  onClose?: () => void
}

/**
 * agent-browser has no raw CDP verb, so commands it lacks (cookie delete by name) open a second
 * CDP client on its browser endpoint, scoped to one page's session, and close it afterwards.
 */
export async function withExternalChromiumPageCdp<T>(
  session: PageInputSession,
  browser: Pick<ExternalChromiumBrowserSession, 'readTabs'>,
  agentPageId: string,
  run: (send: CdpCommandSender, tab: AgentBrowserTab) => Promise<T>,
  options?: ExternalChromiumPageCdpOptions
): Promise<T> {
  const page = await attachExternalChromiumPageCdp(session, browser, agentPageId, options)
  try {
    const result = await run(page.send, page.tab)
    page.close()
    return result
  } catch (error) {
    page.close(true)
    throw error
  }
}

export async function attachExternalChromiumPageCdp(
  session: PageInputSession,
  browser: Pick<ExternalChromiumBrowserSession, 'readTabs'>,
  agentPageId: string,
  options?: ExternalChromiumPageCdpOptions
): Promise<{ send: CdpCommandSender; tab: AgentBrowserTab; close: (failed?: boolean) => void }> {
  const deadline = options?.timeoutMs !== undefined ? Date.now() + options.timeoutMs : undefined
  if (options?.tab && !options.tab.targetId) {
    throw new BrowserError('browser_tab_not_found', `Browser tab ${agentPageId} is not open.`)
  }
  const { cdpUrl } = AgentBrowserCdpUrl.parse(
    await runWithinDeadline(deadline, 'get cdp-url', (timeoutMs, signal) =>
      session.run(['get', 'cdp-url'], timeoutMs !== undefined ? { timeoutMs, signal } : undefined)
    )
  )
  const tab =
    options?.tab ??
    (
      await runWithinDeadline(deadline, 'Browser tab lookup', (_timeoutMs, signal) =>
        browser.readTabs(signal)
      )
    ).find((candidate) => candidate.tabId === agentPageId)
  if (!tab?.targetId) {
    throw new BrowserError('browser_tab_not_found', `Browser tab ${agentPageId} is not open.`)
  }
  const socket = await openSocket(cdpUrl, deadline)
  let heldSession: string | undefined
  const { call, didFail } = cdpCaller(socket, deadline, (id) => {
    if (heldSession && id === heldSession) {
      socket.close()
    }
  })
  try {
    const { sessionId } = AttachedSession.parse(
      await call('Target.attachToTarget', { targetId: tab.targetId, flatten: true })
    )
    if (options?.onClose) {
      heldSession = sessionId
      socket.once('close', options.onClose)
    }
    return {
      tab,
      send: (method, params) => call(method, params, sessionId),
      close: (failed) => (failed || didFail() ? socket.terminate() : socket.close())
    }
  } catch (error) {
    socket.terminate()
    throw error
  }
}

function remainingBudgetMs(deadline: number | undefined, operation: string): number {
  if (deadline === undefined) {
    return CDP_COMMAND_TIMEOUT_MS
  }
  const remaining = deadline - Date.now()
  if (remaining <= 0) {
    throw new BrowserError('browser_timeout', `${operation} timed out.`)
  }
  return remaining
}

async function runWithinDeadline<T>(
  deadline: number | undefined,
  operation: string,
  task: (timeoutMs: number | undefined, signal?: AbortSignal) => Promise<T>
): Promise<T> {
  if (deadline === undefined) {
    return task(undefined, undefined)
  }
  const remaining = remainingBudgetMs(deadline, operation)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending = task(remaining, controller.signal)
  pending.catch(() => undefined)
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new BrowserError('browser_timeout', `${operation} timed out.`))
        }, remaining)
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

function openSocket(url: string, deadline: number | undefined): Promise<WebSocket> {
  const timeoutMs = remainingBudgetMs(deadline, 'Browser DevTools connection')
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { handshakeTimeout: timeoutMs, perMessageDeflate: false })
    let settled = false
    const timer = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      socket.terminate()
      reject(new BrowserError('browser_timeout', 'Browser DevTools connection timed out.'))
    }, timeoutMs)
    socket.once('open', () => {
      if (settled) {
        socket.terminate()
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(socket)
    })
    // Kept for the socket's life: an unhandled late error would crash orcad; `close` follows it.
    socket.on('error', (error) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.terminate()
      reject(
        new BrowserError('browser_error', `Browser DevTools connection failed: ${error.message}`)
      )
    })
    socket.once('close', () => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      reject(new PageCdpDisconnected())
    })
  })
}

function cdpCaller(
  socket: WebSocket,
  deadline: number | undefined,
  onDetach: (id: unknown) => void
): {
  call: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>
  didFail: () => boolean
} {
  let nextId = 0
  let failed = false
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >()
  const failAll = (error: Error): void => {
    for (const waiter of pending.values()) {
      waiter.reject(error)
    }
    pending.clear()
  }
  socket.on('message', (data) => {
    let reply: z.infer<typeof CdpReply>
    try {
      const message = JSON.parse(data.toString())
      if (message?.method === 'Target.detachedFromTarget') {
        onDetach(message.params?.sessionId)
        return
      }
      reply = CdpReply.parse(message)
    } catch {
      // Events carry no id.
      return
    }
    const waiter = pending.get(reply.id)
    pending.delete(reply.id)
    if (reply.error) {
      failed = true
      waiter?.reject(new BrowserError('browser_error', reply.error.message ?? 'CDP command failed'))
    } else {
      waiter?.resolve(reply.result)
    }
  })
  socket.on('close', () => failAll(new PageCdpDisconnected()))
  const call = (
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) {
        failed = true
        reject(new PageCdpDisconnected())
        return
      }
      let timeoutMs: number
      try {
        timeoutMs = remainingBudgetMs(deadline, method)
      } catch (error) {
        failed = true
        reject(error)
        return
      }
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        failed = true
        reject(new BrowserError('browser_timeout', `${method} timed out.`))
      }, timeoutMs)
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        }
      })
      socket.send(JSON.stringify({ id, method, params: params ?? {}, sessionId }), (error) => {
        if (error) {
          failed = true
          const waiter = pending.get(id)
          pending.delete(id)
          waiter?.reject(
            socket.readyState === WebSocket.OPEN
              ? new BrowserError('browser_error', `Browser DevTools send failed: ${error.message}`)
              : new PageCdpDisconnected()
          )
        }
      })
    })
  return { call, didFail: () => failed }
}
