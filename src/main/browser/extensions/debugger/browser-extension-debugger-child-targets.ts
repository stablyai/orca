import { isPlainRecord } from '#shared/validation/plain-record'
import {
  claimOrcaPageSession,
  readRecord,
  readString,
  releaseOrcaPageSession,
  type GuestSessionCdpSender
} from '../../cdp/input/guest-frame-input-sessions'
import { emitBrowserExtensionEvent } from '../api-runtime/browser-extension-api-host'
import { isDebuggableUrl } from './browser-extension-debugger-policy'
import type {
  DebuggeeName,
  DebuggerAttachment,
  DebuggerDetachReason
} from './browser-extension-debugger-sessions'

export function isDebuggableChildUrl(extensionId: string, url: string): boolean {
  return url !== '' && isDebuggableUrl(extensionId, url)
}

const readSessionId = (params: unknown): string | null =>
  isPlainRecord(params) ? (readString(params, 'sessionId') ?? null) : null
const readTargetId = (params: unknown): string | null =>
  readString(readRecord(params, 'targetInfo'), 'targetId') ?? null
const readTargetUrl = (params: unknown): string =>
  readString(readRecord(params, 'targetInfo'), 'url') ?? ''
const readNavigatedFrameUrl = (params: unknown): string | null =>
  readString(readRecord(params, 'frame'), 'url') ?? null

function deleteMappedChildTarget(map: Map<string, string>, childId: string): void {
  for (const [targetId, mapped] of map) {
    if (mapped === childId) {
      map.delete(targetId)
    }
  }
}

type PendingChildRevalidation = { generation: number; buffered: [string, unknown][] }

export function createDebuggerChildSessionGuard(input: {
  extensionId: string
  session: Electron.Session
  contents: Electron.WebContents
  debuggee: DebuggeeName
  send: GuestSessionCdpSender
  getAttachment: () => DebuggerAttachment | null
  end: (reason: DebuggerDetachReason) => void
}) {
  const { extensionId, session, contents, debuggee, send, getAttachment, end } = input
  const revalidating = new Map<string, PendingChildRevalidation>()
  let nextGeneration = 0

  const forwardEvent = (
    eventSessionId: string | undefined,
    own: boolean,
    method: string,
    params: unknown
  ): void => {
    emitBrowserExtensionEvent({ session, extensionId }, 'debugger', 'onEvent', [
      own ? debuggee : { ...debuggee, sessionId: eventSessionId },
      method,
      params
    ])
  }

  const detachChild = (childId: string, parentSessionId?: string): void => {
    void send('Target.detachFromTarget', { sessionId: childId }, parentSessionId)
      .catch(() => send('Target.detachFromTarget', { sessionId: childId }))
      .catch(() => {})
      .finally(() => {
        if (!contents.isDestroyed()) {
          releaseOrcaPageSession(contents, childId)
        }
      })
  }

  const revokeChildSession = (childId: string, parentSessionId?: string): void => {
    const pending = revalidating.get(childId)
    revalidating.delete(childId)
    if (pending) {
      for (const [bufferedMethod, bufferedParams] of pending.buffered) {
        const nestedChild =
          bufferedMethod === 'Target.attachedToTarget' ? readSessionId(bufferedParams) : null
        if (nestedChild) {
          detachChild(nestedChild, childId)
        }
      }
    }
    const current = getAttachment()
    current?.childSessionIds.delete(childId)
    if (current) {
      deleteMappedChildTarget(current.childSessionByTargetId, childId)
    }
    detachChild(childId, parentSessionId ?? current?.sessionId)
  }

  const deliverSessionEvent = (
    attachment: DebuggerAttachment,
    eventSessionId: string,
    own: boolean,
    method: string,
    params: unknown
  ): void => {
    if (!own) {
      if (!attachment.childSessionIds.has(eventSessionId)) {
        return
      }
      const frameUrl = method === 'Page.frameNavigated' ? readNavigatedFrameUrl(params) : null
      if (
        (frameUrl !== null && !isDebuggableChildUrl(extensionId, frameUrl)) ||
        (method === 'Target.targetInfoChanged' &&
          !isDebuggableChildUrl(extensionId, readTargetUrl(params)))
      ) {
        revokeChildSession(eventSessionId)
        return
      }
    }
    const childId = readSessionId(params)
    if (method === 'Target.attachedToTarget' && childId) {
      claimOrcaPageSession(contents, childId)
      if (!isDebuggableChildUrl(extensionId, readTargetUrl(params))) {
        detachChild(childId, eventSessionId)
        return
      }
      attachment.childSessionIds.add(childId)
      const targetId = readTargetId(params)
      if (targetId) {
        attachment.childSessionByTargetId.set(targetId, childId)
      }
    } else if (method === 'Target.detachedFromTarget' && childId) {
      revalidating.delete(childId)
      attachment.childSessionIds.delete(childId)
      deleteMappedChildTarget(attachment.childSessionByTargetId, childId)
      if (!contents.isDestroyed()) {
        releaseOrcaPageSession(contents, childId)
      }
    }
    forwardEvent(eventSessionId, own, method, params)
  }

  const revalidateChildSessions = (): void => {
    const attachment = getAttachment()
    if (!attachment) {
      return
    }
    for (const childId of attachment.childSessionIds) {
      const generation = ++nextGeneration
      const existing = revalidating.get(childId)
      if (existing) {
        existing.generation = generation
      } else {
        // Hold child events until Target.getTargetInfo confirms the frame stayed on an allowed URL.
        revalidating.set(childId, { generation, buffered: [] })
      }
      void send('Target.getTargetInfo', {}, childId)
        .then((info) => {
          const pending = revalidating.get(childId)
          if (!pending || pending.generation !== generation) {
            return
          }
          if (!isDebuggableChildUrl(extensionId, readTargetUrl(info))) {
            revokeChildSession(childId)
            return
          }
          revalidating.delete(childId)
          const current = getAttachment()
          if (
            !current ||
            !current.childSessionIds.has(childId) ||
            !isDebuggableUrl(extensionId, contents.getURL())
          ) {
            return
          }
          for (const [bufferedMethod, bufferedParams] of pending.buffered) {
            const activeRevalidation = revalidating.get(childId)
            if (activeRevalidation) {
              activeRevalidation.buffered.push([bufferedMethod, bufferedParams])
              continue
            }
            if (!current.childSessionIds.has(childId)) {
              break
            }
            deliverSessionEvent(current, childId, false, bufferedMethod, bufferedParams)
          }
        })
        .catch(() => {
          if (revalidating.get(childId)?.generation === generation) {
            revokeChildSession(childId)
          }
        })
    }
  }

  const onMessage = (
    _event: unknown,
    method: string,
    params: unknown,
    eventSessionId?: string
  ): void => {
    const attachment = getAttachment()
    if (!attachment) {
      return
    }
    // A navigation already under way at attach never reached the start listeners.
    if (!isDebuggableUrl(extensionId, contents.getURL())) {
      end('target_closed')
      return
    }
    if (method === 'Target.targetInfoChanged') {
      const targetId = readTargetId(params)
      const mappedChild = targetId ? attachment.childSessionByTargetId.get(targetId) : undefined
      if (mappedChild && !isDebuggableChildUrl(extensionId, readTargetUrl(params))) {
        revokeChildSession(mappedChild)
        return
      }
    }
    if (!eventSessionId) {
      if (
        method === 'Target.detachedFromTarget' &&
        readSessionId(params) === attachment.sessionId
      ) {
        end('target_closed')
      }
      return
    }
    const own = eventSessionId === attachment.sessionId
    if (!own && !attachment.childSessionIds.has(eventSessionId)) {
      return
    }
    if (!own) {
      const frameUrl = method === 'Page.frameNavigated' ? readNavigatedFrameUrl(params) : null
      if (
        (frameUrl !== null && !isDebuggableChildUrl(extensionId, frameUrl)) ||
        (method === 'Target.targetInfoChanged' &&
          !isDebuggableChildUrl(extensionId, readTargetUrl(params)))
      ) {
        revokeChildSession(eventSessionId)
        return
      }
      const pending = revalidating.get(eventSessionId)
      if (pending) {
        const nestedChild = method === 'Target.attachedToTarget' ? readSessionId(params) : null
        if (nestedChild) {
          claimOrcaPageSession(contents, nestedChild)
        }
        pending.buffered.push([method, params])
        return
      }
    }
    deliverSessionEvent(attachment, eventSessionId, own, method, params)
  }

  return { onMessage, revokeChildSession, revalidateChildSessions }
}

export function bindDebuggerTargetListeners(input: {
  extensionId: string
  contents: Electron.WebContents
  onMessage: (_event: unknown, method: string, params: unknown, sessionId?: string) => void
  revalidateChildSessions: () => void
  end: (reason: DebuggerDetachReason) => void
}): () => void {
  const { extensionId, contents, onMessage, revalidateChildSessions, end } = input
  const dbg = contents.debugger
  // Closing a tab detaches Electron's debugger before the page reports itself destroyed.
  const onDebuggerDetach = (_event: unknown, reason: string): void =>
    end(reason === 'target closed' ? 'target_closed' : 'canceled_by_user')
  const onDestroyed = (): void => end('target_closed')
  const onNavigate = (details: { url: string; isMainFrame: boolean }): void => {
    if (details.isMainFrame) {
      if (!isDebuggableUrl(extensionId, details.url)) {
        end('target_closed')
      }
    } else if (!isDebuggableChildUrl(extensionId, details.url)) {
      revalidateChildSessions()
    }
  }
  const onCommit = (_event: unknown, url: string): void => {
    if (!isDebuggableUrl(extensionId, url)) {
      end('target_closed')
    }
  }
  const onFrameCommit = (
    _event: unknown,
    url: string,
    _code: number,
    _status: string,
    isMainFrame: boolean
  ): void => {
    if (!isMainFrame && !isDebuggableChildUrl(extensionId, url)) {
      revalidateChildSessions()
    }
  }
  dbg.on('message', onMessage)
  dbg.on('detach', onDebuggerDetach)
  contents.on('destroyed', onDestroyed)
  contents.on('did-start-navigation', onNavigate)
  contents.on('did-redirect-navigation', onNavigate)
  contents.on('did-navigate', onCommit)
  contents.on('did-frame-navigate', onFrameCommit)
  return () => {
    if (contents.isDestroyed()) {
      return
    }
    dbg.removeListener('message', onMessage)
    dbg.removeListener('detach', onDebuggerDetach)
    contents.removeListener('destroyed', onDestroyed)
    contents.removeListener('did-start-navigation', onNavigate)
    contents.removeListener('did-redirect-navigation', onNavigate)
    contents.removeListener('did-navigate', onCommit)
    contents.removeListener('did-frame-navigate', onFrameCommit)
  }
}
