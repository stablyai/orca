// Local loopback OAuth callback catcher for remote-host sign-ins on Desktop: binds 127.0.0.1 /
// localhost on the user's machine, holds the browser tab on "Finishing sign-in…" while the remote
// host exchanges the code over RPC, and renders the final outcome page.
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type {
  OauthLoopbackOpened,
  OauthLoopbackOutcome,
  OauthLoopbackWaitResult
} from '../../shared/oauth-loopback-ipc'
import {
  serveHeldLoopbackCallback,
  type HeldLoopbackReturn,
  type LoopbackBindHost
} from '../orca-profiles/cloud-auth/loopback-callback'
import {
  orcaCallbackOutcome,
  orcaCallbackReceivedPage
} from '../orca-profiles/cloud-auth/profile-cloud-callback-page'
import { translateMain as t } from '../i18n/main-i18n'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'

const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 10 * 60_000
const HOLD_MS = 30_000
const MAX_LISTENERS_PER_OWNER = 8
const MAX_LISTENERS_GLOBAL = 32

const ListenerId = () => z.string().min(1).max(64)
const OpenArgs = lazyZodSchema(() =>
  z.object({
    host: z.enum(['127.0.0.1', 'localhost', '::1']).optional(),
    port: z
      .number()
      .int()
      .refine((n) => n === 0 || (n >= 1024 && n <= 65_535))
      .optional(),
    path: z
      .string()
      .min(1)
      .max(1024)
      .refine((p) => p.startsWith('/') && !/[\s\r\n?#]/.test(p)),
    expectedState: z.string().min(1).max(2048).optional(),
    requireState: z.boolean().optional(),
    timeoutMs: z.number().finite().positive().optional()
  })
)
const ListenerIdArgs = lazyZodSchema(() => z.object({ listenerId: ListenerId() }))
const ArmArgs = lazyZodSchema(() =>
  z.object({ listenerId: ListenerId(), expectedState: z.string().min(1).max(2048) })
)
const clampedText = (max: number) =>
  z
    .string()
    .max(4_096)
    .transform((text) => text.trim().slice(0, max) || undefined)
    .optional()
const FinishArgs = lazyZodSchema(() =>
  z.object({
    listenerId: ListenerId(),
    outcome: z.object({ ok: z.boolean(), heading: clampedText(160), line: clampedText(320) })
  })
)

const RELAY_ERRORS = {
  timeout: 'timeout',
  cancelled: 'cancelled',
  unavailable: 'unavailable',
  failed: 'failed'
} as const

type AcceptedCallback = { query: string; rawSearch: string }
type ListenerEntry = {
  ownerId: number
  controller: AbortController
  armed: boolean
  expectedState: string | null
  held: HeldLoopbackReturn<AcceptedCallback> | null
  received: PromiseWithResolvers<OauthLoopbackWaitResult>
  holdCleanup?: ReturnType<typeof setTimeout>
  dispose: () => void
  ended: boolean
}

function isValidCallbackQuery(
  query: URLSearchParams,
  armed: boolean,
  expectedState: string | null
): boolean {
  if (!armed || query.has('code') === query.has('error')) {
    return false
  }
  const names = [...query.keys()]
  if (new Set(names).size !== names.length) {
    return false
  }
  if (expectedState === null) {
    return true
  }
  const a = Buffer.from(query.get('state') ?? '')
  const b = Buffer.from(expectedState)
  return a.length === b.length && timingSafeEqual(a, b)
}

const outcomeHtml = ({ ok, heading, line }: OauthLoopbackOutcome): string =>
  orcaCallbackOutcome({
    ok,
    heading:
      heading ??
      (ok
        ? t('bots.toolApp.signedIn', 'Signed in')
        : t('auth.callback.couldNotSignIn', 'Couldn’t sign in')),
    line:
      line ??
      (ok
        ? t('auth.callback.closeTabReturnOrca', 'You can close this tab and return to Orca.')
        : t('auth.callback.returnAndTryAgain', 'Return to Orca and try again.'))
  })

const holdPendingHtml = (): string =>
  orcaCallbackOutcome({
    ok: null,
    heading: t('auth.callback.finishingInOrca', 'Finishing in Orca'),
    line: t('auth.callback.checkInOrca', 'Return to Orca to check whether sign-in completed.')
  })

export function createOauthLoopbackRelay(holdMs = HOLD_MS) {
  const entries = new Map<string, ListenerEntry>()

  const countForOwner = (ownerId: number): number =>
    [...entries.values()].filter((entry) => entry.ownerId === ownerId).length

  const remove = (listenerId: string, entry: ListenerEntry): void => {
    if (entries.get(listenerId) !== entry) {
      return
    }
    entries.delete(listenerId)
    entry.ended = true
    clearTimeout(entry.holdCleanup)
    entry.dispose()
    entry.received.resolve({ status: 'ended' })
  }

  const owned = (ownerId: number, listenerId: string): ListenerEntry | null => {
    const entry = entries.get(listenerId)
    return entry?.ownerId === ownerId ? entry : null
  }

  const open = async (
    ownerId: number,
    raw: unknown,
    ownerSignal?: AbortSignal,
    onDispose?: () => void
  ): Promise<OauthLoopbackOpened | null> => {
    let parsed: z.infer<typeof OpenArgs>
    try {
      parsed = OpenArgs.parse(raw)
    } catch (error) {
      onDispose?.()
      throw error
    }
    if (
      ownerSignal?.aborted ||
      entries.size >= MAX_LISTENERS_GLOBAL ||
      countForOwner(ownerId) >= MAX_LISTENERS_PER_OWNER
    ) {
      onDispose?.()
      return null
    }
    const listenerId = randomUUID()
    const host: LoopbackBindHost = parsed.host ?? '127.0.0.1'
    const requestedPort = parsed.port ?? 0
    const timeoutMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(MIN_TIMEOUT_MS, parsed.timeoutMs ?? MAX_TIMEOUT_MS)
    )
    const controller = new AbortController()
    const onOwnerAbort = (): void => {
      controller.abort()
      remove(listenerId, entry)
    }
    ownerSignal?.addEventListener('abort', onOwnerAbort, { once: true })
    let disposed = false
    const entry: ListenerEntry = {
      ownerId,
      controller,
      armed: parsed.expectedState !== undefined || !parsed.requireState,
      expectedState: parsed.expectedState ?? null,
      held: null,
      received: Promise.withResolvers<OauthLoopbackWaitResult>(),
      dispose: () => {
        if (!disposed) {
          disposed = true
          ownerSignal?.removeEventListener('abort', onOwnerAbort)
          onDispose?.()
        }
      },
      ended: false
    }
    entries.set(listenerId, entry)

    let boundPort = requestedPort
    const opened = Promise.withResolvers<number>()
    const returned = serveHeldLoopbackCallback<AcceptedCallback>({
      host,
      port: requestedPort,
      path: parsed.path,
      timeoutMs,
      signal: controller.signal,
      errors: RELAY_ERRORS,
      hold: { received: orcaCallbackReceivedPage(), pending: holdPendingHtml(), ms: holdMs },
      read: (url) =>
        isValidCallbackQuery(url.searchParams, entry.armed, entry.expectedState)
          ? { kind: 'accept', value: { query: url.search.slice(1), rawSearch: url.search } }
          : {
              kind: 'stray',
              message: t('auth.callback.nothingToFinish', 'Nothing to finish here. Return to Orca.')
            },
      onListening: (port) => {
        boundPort = port
        opened.resolve(port)
      }
    })
    returned.then(
      (held) => {
        entry.held = held
        const authority = host === '::1' ? '[::1]' : host
        entry.received.resolve({
          status: 'received',
          callbackUrl: `http://${authority}:${boundPort}${parsed.path}${held.value.rawSearch}`,
          query: held.value.query
        })
        entry.holdCleanup = setTimeout(() => remove(listenerId, entry), holdMs + 1_000)
        entry.holdCleanup.unref?.()
      },
      () => remove(listenerId, entry)
    )
    const openResult = await Promise.race([
      opened.promise,
      returned.then(
        () => null,
        () => null
      )
    ])
    if (openResult === null || controller.signal.aborted) {
      controller.abort()
      remove(listenerId, entry)
      return null
    }
    return { listenerId, port: openResult }
  }

  const finishOrCancel = (ownerId: number, listenerId: string, outcome?: OauthLoopbackOutcome) => {
    const entry = owned(ownerId, listenerId)
    if (!entry) {
      return
    }
    void (outcome && entry.held
      ? entry.held.answer(outcomeHtml(outcome))
      : entry.controller.abort())
    remove(listenerId, entry)
  }

  return {
    open,
    arm: (ownerId: number, listenerId: string, expectedState: string): boolean => {
      const entry = owned(ownerId, listenerId)
      if (!entry || entry.ended || entry.held) {
        return false
      }
      entry.expectedState = expectedState
      entry.armed = true
      return true
    },
    wait: (ownerId: number, listenerId: string): Promise<OauthLoopbackWaitResult> =>
      owned(ownerId, listenerId)?.received.promise ?? Promise.resolve({ status: 'ended' }),
    finish: finishOrCancel,
    cancel: (ownerId: number, listenerId: string): void => finishOrCancel(ownerId, listenerId),
    activeCount: (): number => entries.size
  }
}

const relay = createOauthLoopbackRelay()

export function handleOauthLoopbackOpen(
  event: IpcMainInvokeEvent,
  raw: unknown,
  lifetime?: { signal: AbortSignal; dispose: () => void }
): Promise<OauthLoopbackOpened | null> {
  if (lifetime?.signal.aborted || event.sender.isDestroyed()) {
    lifetime?.dispose()
    return Promise.resolve(null)
  }
  const { signal, dispose } = lifetime ?? abortWhenRendererGone(event.sender)
  return relay.open(event.sender.id, raw, signal, dispose)
}

export function registerOauthLoopbackHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    for (const action of ['open', 'arm', 'wait', 'finish', 'cancel']) {
      ipcMain.removeHandler(`oauthLoopback:${action}`)
    }
  }
  const parseId = (raw: unknown): string => ListenerIdArgs.parse(raw).listenerId
  ipc.handle('oauthLoopback:open', (event, raw: unknown) => handleOauthLoopbackOpen(event, raw))
  ipc.handle('oauthLoopback:arm', (event, raw: unknown) => {
    const { listenerId, expectedState } = ArmArgs.parse(raw)
    return relay.arm(event.sender.id, listenerId, expectedState)
  })
  ipc.handle('oauthLoopback:wait', (e, raw: unknown) => relay.wait(e.sender.id, parseId(raw)))
  ipc.handle('oauthLoopback:finish', (e, raw: unknown) => {
    const { listenerId, outcome } = FinishArgs.parse(raw)
    relay.finish(e.sender.id, listenerId, outcome)
  })
  ipc.handle('oauthLoopback:cancel', (e, raw: unknown) => relay.cancel(e.sender.id, parseId(raw)))
}
