import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  acquireElectronDebugger,
  type ElectronDebuggerLease
} from '../../cdp/debugger/electron-debugger-lease'
import {
  attachOrcaPageSession,
  releaseOrcaPageSession
} from '../../cdp/input/guest-frame-input-sessions'
import type { FencedHeldInput } from '../../cdp/input/input-delivery-fence'
import {
  emitBrowserExtensionEvent,
  holdBrowserExtensionWorker
} from '../api-runtime/browser-extension-api-host'
import {
  bindDebuggerTargetListeners,
  createDebuggerChildSessionGuard
} from './browser-extension-debugger-child-targets'
import {
  HELD_INPUT_CLEANUP_TIMEOUT_MS,
  flushDebuggerHeldInputs,
  type ReleaseHeldInputFn
} from './browser-extension-debugger-held-input'
import { isDebuggableUrl } from './browser-extension-debugger-policy'

/** How the extension named the target; echoed back as the source of its events. */
export type DebuggeeName = { tabId: number } | { targetId: string }

export type DebuggerDetachReason = 'target_closed' | 'canceled_by_user'

/**
 * One extension's chrome.debugger attachment to one page: a CDP session of its own on the page's
 * shared debugger, so its events and domain state never mix with Orca's or another extension's.
 */
export type DebuggerAttachment = {
  extensionId: string
  session: Electron.Session
  contents: Electron.WebContents
  debuggee: DebuggeeName
  sessionId: string
  childSessionIds: Set<string>
  childSessionByTargetId: Map<string, string>
  heldInputs: Map<string, FencedHeldInput>
  /** Inputs reach the page in the order the extension sent them. */
  inputQueue: Promise<unknown>
  revokeChildSession: (childSessionId: string) => void
}

export type CreateDebuggerAttachmentOptions = {
  releaseHeldInput?: ReleaseHeldInputFn
  releaseTimeoutMs?: number
}

type Entry = {
  session: Electron.Session
  attachment: DebuggerAttachment | null
  disposing: boolean
  dispose: () => Promise<void>
}

const entries = new Map<Electron.WebContents, Map<string, Entry>>()
/** Serializes retiring held-input cleanup before a replacement attachment starts on the same page. */
const retiringByContents = new WeakMap<Electron.WebContents, Promise<void>>()
const watchedSessions = new WeakSet<Electron.Session>()

function isExtensionLoaded(sess: Electron.Session, extensionId: string): boolean {
  return typeof sess.extensions.getExtension === 'function'
    ? Boolean(sess.extensions.getExtension(extensionId))
    : true
}

export function hasDebuggerAttachment(contents: Electron.WebContents): boolean {
  return [...(entries.get(contents)?.values() ?? [])].some((entry) => entry.attachment)
}

export function findDebuggerAttachment(
  extensionId: string,
  contents: Electron.WebContents
): DebuggerAttachment | null {
  return entries.get(contents)?.get(extensionId)?.attachment ?? null
}

/** False once it detached or its page became one the extension may not see. */
export function isDebuggerAttachmentLive(attachment: DebuggerAttachment): boolean {
  const { extensionId, contents } = attachment
  return (
    findDebuggerAttachment(extensionId, contents) === attachment &&
    !contents.isDestroyed() &&
    isDebuggableUrl(extensionId, contents.getURL())
  )
}

export async function detachDebuggerAttachment(
  extensionId: string,
  contents: Electron.WebContents
): Promise<void> {
  await entries.get(contents)?.get(extensionId)?.dispose()
}

function watchExtensionUnloads(sess: Electron.Session): void {
  if (watchedSessions.has(sess)) {
    return
  }
  watchedSessions.add(sess)
  sess.extensions.on('extension-unloaded', (_event, extension) => {
    for (const byExtension of entries.values()) {
      const entry = byExtension.get(extension.id)
      if (entry?.session === sess) {
        void entry.dispose()
      }
    }
  })
}

async function waitForPageRetirements(
  session: Electron.Session,
  contents: Electron.WebContents,
  extensionId: string
): Promise<boolean> {
  let unloadedWhileWaiting = !isExtensionLoaded(session, extensionId)
  const onUnload = (_event: unknown, unloaded: { id: string }): void => {
    if (unloaded.id === extensionId) {
      unloadedWhileWaiting = true
    }
  }
  session.extensions.on('extension-unloaded', onUnload)
  try {
    for (
      let retiring = retiringByContents.get(contents);
      retiring;
      retiring = retiringByContents.get(contents)
    ) {
      await retiring
      if (
        unloadedWhileWaiting ||
        !isExtensionLoaded(session, extensionId) ||
        contents.isDestroyed() ||
        !isDebuggableUrl(extensionId, contents.getURL())
      ) {
        throw new Error('Cannot access contents of this page')
      }
      const concurrent = entries.get(contents)?.get(extensionId)
      if (concurrent && !concurrent.disposing) {
        return false
      }
    }
    if (unloadedWhileWaiting || !isExtensionLoaded(session, extensionId)) {
      throw new Error('Cannot access contents of this page')
    }
    return true
  } finally {
    session.extensions.removeListener('extension-unloaded', onUnload)
  }
}

/** Returns false when this extension already debugs the page. */
export async function createDebuggerAttachment(
  extension: Electron.Extension,
  session: Electron.Session,
  contents: Electron.WebContents,
  debuggee: DebuggeeName,
  options?: CreateDebuggerAttachmentOptions
): Promise<boolean> {
  const extensionId = extension.id
  const existing = entries.get(contents)?.get(extensionId)
  if (existing && !existing.disposing) {
    return false
  }
  if (!(await waitForPageRetirements(session, contents, extensionId))) {
    return false
  }
  let byExtension = entries.get(contents)
  if (byExtension?.has(extensionId)) {
    return false
  }
  byExtension ??= new Map()
  entries.set(contents, byExtension)
  watchExtensionUnloads(session)

  const dbg = contents.debugger
  let lease: ElectronDebuggerLease | null = null
  let releaseWorker: (() => void) | null = null
  let stopListeners: (() => void) | null = null
  let disposePromise: Promise<void> | null = null
  const send = (method: string, params: Record<string, unknown>, sessionId?: string) =>
    dbg.sendCommand(method, params, sessionId)

  const isHeldByPeer = (inputId: string): boolean => {
    for (const [peerId, peerEntry] of byExtension) {
      if (
        peerId !== extensionId &&
        !peerEntry.disposing &&
        peerEntry.attachment?.heldInputs.has(inputId)
      ) {
        return true
      }
    }
    return false
  }

  const entry: Entry = {
    session,
    attachment: null,
    disposing: false,
    dispose: () => {
      if (disposePromise) {
        return disposePromise
      }
      entry.disposing = true
      const attachment = entry.attachment
      entry.attachment = null
      stopListeners?.()
      releaseWorker?.()
      const timeoutMs = options?.releaseTimeoutMs ?? HELD_INPUT_CLEANUP_TIMEOUT_MS
      const previous = retiringByContents.get(contents) ?? Promise.resolve()
      const runCleanup = async (): Promise<void> => {
        try {
          if (attachment) {
            await flushDebuggerHeldInputs({
              contents,
              extensionId,
              heldInputs: attachment.heldInputs,
              isHeldByPeer,
              releaseHeldInput: options?.releaseHeldInput,
              timeoutMs
            })
          }
          if (attachment && !contents.isDestroyed() && dbg.isAttached()) {
            await withTimeout(
              send('Target.detachFromTarget', { sessionId: attachment.sessionId }),
              timeoutMs,
              undefined
            )
          }
        } catch {
          // The page or its session is already gone.
        } finally {
          if (attachment && !contents.isDestroyed()) {
            for (const sessionId of [attachment.sessionId, ...attachment.childSessionIds]) {
              releaseOrcaPageSession(contents, sessionId)
            }
          }
          if (byExtension.get(extensionId) === entry) {
            byExtension.delete(extensionId)
          }
          if (byExtension.size === 0 && entries.get(contents) === byExtension) {
            entries.delete(contents)
          }
          lease?.release()
        }
      }
      const next = previous.then(runCleanup, runCleanup)
      disposePromise = next
      retiringByContents.set(contents, next)
      void next.finally(() => {
        if (retiringByContents.get(contents) === next) {
          retiringByContents.delete(contents)
        }
      })
      return next
    }
  }
  byExtension.set(extensionId, entry)

  const end = (reason: DebuggerDetachReason): void => {
    const attached = entry.attachment
    void entry.dispose()
    if (attached) {
      emitBrowserExtensionEvent({ session, extensionId }, 'debugger', 'onDetach', [
        debuggee,
        reason
      ])
    }
  }

  const { onMessage, revokeChildSession, revalidateChildSessions } =
    createDebuggerChildSessionGuard({
      extensionId,
      session,
      contents,
      debuggee,
      send,
      getAttachment: () => entry.attachment,
      end
    })

  try {
    lease = acquireElectronDebugger(contents)
    stopListeners = bindDebuggerTargetListeners({
      extensionId,
      contents,
      onMessage,
      revalidateChildSessions,
      end
    })
    const sessionId = await attachOrcaPageSession(contents, send)
    if (entry.disposing || !isExtensionLoaded(session, extensionId)) {
      await send('Target.detachFromTarget', { sessionId }).catch(() => {})
      releaseOrcaPageSession(contents, sessionId)
      throw new Error('The debugger detached while attaching')
    }
    entry.attachment = {
      extensionId,
      session,
      contents,
      debuggee,
      sessionId,
      childSessionIds: new Set(),
      childSessionByTargetId: new Map(),
      heldInputs: new Map(),
      inputQueue: Promise.resolve(),
      revokeChildSession: (childId) => revokeChildSession(childId)
    }
    // Chrome keeps a worker alive while it debugs.
    releaseWorker = holdBrowserExtensionWorker(session, extensionId)
    return true
  } catch (error) {
    await entry.dispose()
    throw error
  }
}
