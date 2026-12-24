import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import { openBotHomeChat } from '../bots/core/host-bots-read'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { appendReturnedDraftText } from '../../../src/shared/native-chat/input/drafts/returned-draft-text'
import {
  closeMobileNativeChatEditInputs,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from './native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { saveMobileNativeChatDraft } from './native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import {
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from './native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from './native-chat/conversation/mobile-native-chat-scope-key'
import { setHomeChatCheck } from './native-chat/home-chat-confirmation-store'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import {
  pendingSelectionTabId,
  type PendingSessionSelection
} from './tabs/pending-session-selection'
import { useForgetSessionRouteRequest, useSessionRouteRequest } from './use-session-route-request'

const CONFIRM_TIMEOUT_MS = 15_000
// Longer than opening a chat may take (its own deadline is 15 s).
const REPLACEMENT_OPEN_TIMEOUT_MS = 20_000

type Target = { botId: string; sessionId: string }

function targetOf(value: string | undefined): Target | null {
  const at = value?.indexOf('/') ?? -1
  return value && at > 0 ? { botId: value.slice(0, at), sessionId: value.slice(at + 1) } : null
}

/** Hands everything waiting in one chat's composer to another's, uploads still on their way included. */
function moveDraft(from: string, to: string): void {
  const text = readMobileNativeChatDraftText(from)
  const { targetSelection, targetSelectionTouched } = readMobileNativeChatDraftInputs(from)
  setMobileNativeChatDraftText(to, (current) => appendReturnedDraftText(current, text))
  closeMobileNativeChatEditInputs(from, to)
  // The latest pick is the one made here; with none made, the other chat keeps its own.
  if (targetSelection || targetSelectionTouched) {
    updateMobileNativeChatDraftInputs(to, (current) => ({
      ...current,
      targetSelection,
      targetSelectionTouched
    }))
  }
  setMobileNativeChatDraftText(from, '')
  saveMobileNativeChatDraft(from, 'immediate')
}

/** Confirms a Home Chat opened from a list before anything is sent to it. A replaced one hands its
 *  draft to the current Home Chat, whose pane request this returns; a failed check waits for a
 *  retry, or runs again on reconnect. */
export function useHomeChatConfirmation(scope: {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string | undefined
  worktreeId: string
  sessionTabs: readonly MobileSessionTab[]
  activeSessionTabId: string | null
  pendingSelectionRef: { readonly current: PendingSessionSelection | null }
}): { value: string } | null {
  const { client, connState, hostId, worktreeId, sessionTabs, activeSessionTabId } = scope
  const { pendingSelectionRef } = scope
  const request = useSessionRouteRequest('homeChat', SESSION_PANE_INTENT_PARAM, undefined, true)
  const forget = useForgetSessionRouteRequest('homeChat')
  const target = useMemo(() => targetOf(request?.value), [request])
  const [attempt, setAttempt] = useState(0)
  const [replacement, setReplacement] = useState<{
    target: Target
    attempt: number
    sessionId: string
    pane: { value: string }
    away: boolean
  } | null>(null)
  const settled = useRef<Target | null>(null)
  const landed = useRef<{ target: Target; dropped: boolean } | null>(null)
  // `tabIds`: every tab this tap's draft may be in, the listed chat's and any replacement's.
  const shown = useRef<{ target: Target; tabIds: string[] } | null>(null)
  const active = sessionTabs.find((tab) => tab.id === activeSessionTabId)
  const activeSessionId = active?.type === 'agent-session' ? active.sessionId : null

  // Before paint, so the chat is never sendable first.
  useLayoutEffect(() => {
    if (!target) {
      return
    }
    setHomeChatCheck(target.sessionId, { status: 'checking' })
    return () => setHomeChatCheck(target.sessionId, null)
  }, [target])

  useEffect(() => {
    if (target && active && activeSessionId === target.sessionId) {
      const tabIds = shown.current?.target === target ? shown.current.tabIds : []
      shown.current = { target, tabIds: [...new Set([...tabIds, active.id])] }
    }
  }, [active, activeSessionId, target])

  const fail = useEffectEvent((checked: Target, reason: string | null) =>
    setHomeChatCheck(checked.sessionId, {
      status: 'failed',
      reason,
      retry: () => {
        setHomeChatCheck(checked.sessionId, { status: 'checking' })
        setAttempt((current) => current + 1)
      }
    })
  )
  const land = useEffectEvent((checked: Target, draftTo: MobileSessionTab) => {
    landed.current = { target: checked, dropped: false }
    const tabIds = shown.current?.target === checked ? shown.current.tabIds : []
    for (const from of tabIds) {
      if (hostId && from !== draftTo.id) {
        moveDraft(
          mobileNativeChatScopeKey(hostId, worktreeId, from)!,
          mobileNativeChatScopeKey(hostId, worktreeId, draftTo.id)!
        )
      }
    }
    shown.current = { target: checked, tabIds: [...new Set([...tabIds, draftTo.id])] }
  })
  const settle = useEffectEvent((checked: Target) => {
    settled.current = checked
    forget(`${checked.botId}/${checked.sessionId}`)
    setHomeChatCheck(checked.sessionId, null)
  })
  const answer = useEffectEvent((checked: Target, sessionId: string) => {
    if (sessionId === checked.sessionId) {
      settle(checked)
      return
    }
    setReplacement({
      target: checked,
      attempt,
      sessionId,
      pane: { value: chatPaneKey(sessionId) },
      // The person went to another tab: their choice stands until they come back to this one.
      away: shown.current?.target === checked && activeSessionId !== checked.sessionId
    })
  })

  const moving = replacement?.target === target && replacement?.attempt === attempt
  useEffect(() => {
    if (!target || !client || connState !== 'connected' || moving || settled.current === target) {
      return
    }
    let live = true
    setHomeChatCheck(target.sessionId, { status: 'checking' })
    openBotHomeChat(client, target.botId, {
      timeoutMs: CONFIRM_TIMEOUT_MS,
      failWhenDisconnected: true
    }).then(
      (opened) => {
        if (live && 'refusal' in opened) {
          fail(target, opened.refusal)
        } else if (live && 'sessionId' in opened) {
          answer(target, opened.sessionId)
        }
      },
      () => live && fail(target, null)
    )
    return () => {
      live = false
    }
  }, [attempt, client, connState, moving, target])

  const away = moving && replacement?.away === true
  if (away && activeSessionId === target?.sessionId) {
    setReplacement({ ...replacement!, away: false })
  }
  const movingTo = moving ? replacement?.sessionId : undefined
  const arrived = movingTo !== undefined && activeSessionId === movingTo
  useEffect(() => {
    if (!target || movingTo === undefined || settled.current === target) {
      return
    }
    const landing = landed.current?.target === target ? landed.current : null
    if (arrived && active) {
      if (!landing) {
        land(target, active)
      }
      // The phone switches before the host does, so until then the old chat can come back.
      if (connState !== 'connected') {
        landed.current!.dropped = true
      } else if (active.isActive) {
        settle(target)
      }
      return
    }
    if (landing) {
      if (activeSessionId !== target.sessionId) {
        return
      }
      // Only a tab the person picked is pending here; a host snapshot restores one without that.
      if (pendingSelectionTabId(pendingSelectionRef.current) === activeSessionTabId) {
        settle(target)
        return
      }
      landed.current = null
      if (landing.dropped) {
        setAttempt((current) => current + 1)
      } else {
        fail(target, null)
      }
      return
    }
    if (away) {
      return
    }
    // A dropped connection ends the opening, so the host is asked afresh once it is back.
    if (connState !== 'connected') {
      setAttempt((current) => current + 1)
      return
    }
    const timer = setTimeout(() => fail(target, null), REPLACEMENT_OPEN_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [
    active,
    activeSessionId,
    activeSessionTabId,
    arrived,
    away,
    connState,
    movingTo,
    pendingSelectionRef,
    target
  ])

  return replacement?.target === target && !replacement?.away ? (replacement?.pane ?? null) : null
}
