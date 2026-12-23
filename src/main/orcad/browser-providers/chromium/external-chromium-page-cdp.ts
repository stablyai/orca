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

export type ExternalChromiumPageCdpOptions = {
  timeoutMs?: number
  tab?: AgentBrowserTab
}

export async function readExternalChromiumBrowserCdpUrl(
  session: Pick<PageInputSession, 'run'>,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<string> {
  return AgentBrowserCdpUrl.parse(await session.run(['get', 'cdp-url'], options)).cdpUrl
}

export function withExternalChromiumBrowserCdp<T>(
  cdpUrl: string,
  run: (send: CdpCommandSender) => Promise<T>,
  deadline: number
): Promise<T> {
  return withCdpSocket(cdpUrl, deadline, (call) => run((method, params) => call(method, params)))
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
  const deadline = options?.timeoutMs !== undefined ? Date.now() + options.timeoutMs : undefined
  if (options?.tab && !options.tab.targetId) {
    throw new BrowserError('browser_tab_not_found', `Browser tab ${agentPageId} is not open.`)
  }
  const cdpUrl = await resolveCdpUrl(session, deadline)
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
  return withCdpSocket(cdpUrl, deadline, async (call) => {
    const { sessionId } = AttachedSession.parse(
      await call('Target.attachToTarget', { targetId: tab.targetId, flatten: true })
    )
    return await run((method, params) => call(method, params, sessionId), tab)
  })
}

export function deleteExternalChromiumCookie(
  session: PageInputSession,
  browser: Pick<ExternalChromiumBrowserSession, 'readTabs'>,
  agentPageId: string,
  params: Record<string, unknown>
) {
  // agent-browser's `cookies clear` ignores filters and wipes the whole jar.
  return withExternalChromiumPageCdp(session, browser, agentPageId, async (send, tab) => {
    const { deleteCookieByName } =
      await import('../../../browser/cookies/browser-cookie-delete-by-name')
    return deleteCookieByName(send, String(params.name ?? ''), {
      domain: typeof params.domain === 'string' ? params.domain : undefined,
      url: typeof params.url === 'string' ? params.url : undefined,
      pageUrl: tab.url
    })
  })
}

async function resolveCdpUrl(
  session: Pick<PageInputSession, 'run'>,
  deadline: number | undefined
): Promise<string> {
  return runWithinDeadline(deadline, 'get cdp-url', (timeoutMs, signal) =>
    readExternalChromiumBrowserCdpUrl(
      session,
      timeoutMs !== undefined ? { timeoutMs, signal } : undefined
    )
  )
}

async function withCdpSocket<T>(
  cdpUrl: string,
  deadline: number | undefined,
  run: (call: ReturnType<typeof cdpCaller>['call']) => Promise<T>
): Promise<T> {
  const socket = await openSocket(cdpUrl, deadline)
  const { call, didFail } = cdpCaller(socket, deadline)
  let completed = false
  try {
    const result = await run(call)
    completed = true
    return result
  } finally {
    if (!completed || didFail()) {
      socket.terminate()
    } else {
      socket.close()
    }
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

export async function runWithinDeadline<T>(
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
    socket.on('error', () => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.terminate()
      reject(new BrowserError('browser_error', 'Browser DevTools connection failed.'))
    })
    socket.once('close', () => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      reject(new BrowserError('browser_error', 'Browser DevTools connection closed.'))
    })
  })
}

function cdpCaller(
  socket: WebSocket,
  deadline: number | undefined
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
      reply = CdpReply.parse(JSON.parse(data.toString()))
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
  socket.on('close', () =>
    failAll(new BrowserError('browser_error', 'Browser DevTools connection closed.'))
  )
  const call = (
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) {
        failed = true
        reject(new BrowserError('browser_error', 'Browser DevTools connection closed.'))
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
            new BrowserError('browser_error', `Browser DevTools send failed: ${error.message}`)
          )
        }
      })
    })
  return { call, didFail: () => failed }
}
