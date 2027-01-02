import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  latestNativeChatUsageLimitCut,
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  nativeChatUsageLimitAutoContinueKind,
  usageLimitContinueAtForCut,
  usageLimitLimitedAccountForCut,
  usageLimitContinueResetForCut,
  usageLimitAutoStateForCut,
  usageLimitPickForTurn,
  usageLimitSwitchResetAtForCut,
  type NativeChatUsageLimitAutoContinueKind
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-auto-continue'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import type { AgentJournalCardSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { mobileStructuredSessionStatusFeed } from '../agent-session/mobile-structured-session-status-feed'
import {
  antigravityChatAccounts,
  type AntigravityChatAccounts
} from '../../../accounts/antigravity-account-switch'
import { callAgentSession } from '../agent-session/mobile-structured-agent-session-rpc'
import type {
  MobileStructuredAgentSessionArgs,
  StructuredMobileSession
} from '../agent-session/mobile-structured-agent-session-contract'
import { subscribeToAppState } from '../../../hooks/use-now'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** The usage-limit row the person can act on: the latest cut while nothing is running or sending. */
export type MobileNativeChatUsageLimit = {
  turnItemId: string
  /** The host's automatic continue for this cut; null when it has none to show. */
  autoContinue: Exclude<NativeChatUsageLimitAutoContinueKind, 'off'> | null
  /** The reset the host's automatic continue waits for; later than the cut's while the account is spent. */
  continueAt: number | undefined
  /** `continueAt`, only while the host publishes a state for this very cut; no guess otherwise. */
  waitsUntil: number | undefined
  /** When the host expects to go on sooner, on another account; to show, never to act on. */
  switchAt: number | undefined
  /** The account the chat moved to, itself out of quota until `continueAt`. */
  limitedAccount: string | undefined
  /** The person picked another account with no known room: Continue tries it now, and `autoAt` is
   *  when the host tries by itself, if it will. */
  picked: { autoAt: number | undefined } | null
  /** Turns the host's automatic continue for this cut on or off; null when the host takes neither
   *  from a phone now (an older host after a cancel, or a cut it could not schedule). Resolves false
   *  when the host refused or did not answer. */
  setAutoContinue: ((on: boolean) => Promise<boolean>) | null
  /** Where a change still in flight is taking the automatic continue; null when none is. */
  autoContinuePending: boolean | null
  /** Undefined until the host first answers for this cut; later re-asks keep the last answer. */
  canSwitchAccount: boolean | undefined
  /** This Antigravity chat's host takes a phone's pick of another saved account; separate from
   *  canSwitchAccount, which older phones offer for any agent. */
  antigravityAccounts: AntigravityChatAccounts | null
  /** Sends NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE for this cut. */
  continueNow: () => void
}

const PENDING_PUBLISH_MS = 5_000
const MAX_TIMEOUT_MS = 2_147_483_647

/** True from `at` on, by one timer that re-arms itself when it fires early. `live` also rechecks as
 *  the app comes back to the front, where a suspended timer may be late. */
export function useUsageLimitTimePassed(at: number | undefined, live: boolean): boolean {
  const subscribe = useCallback(
    (passed: () => void) => {
      if (at === undefined || Date.now() >= at) {
        return () => {}
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      let stopWatching = () => {}
      const stop = (): void => {
        clearTimeout(timer)
        stopWatching()
      }
      const check = (): void => {
        clearTimeout(timer)
        const wait = at - Date.now()
        if (wait > 0) {
          timer = setTimeout(check, Math.min(wait, MAX_TIMEOUT_MS))
        } else {
          stop()
          passed()
        }
      }
      if (live) {
        stopWatching = subscribeToAppState(check)
      }
      check()
      return stop
    },
    [at, live]
  )
  const read = () => at !== undefined && Date.now() >= at
  return useSyncExternalStore(subscribe, read, read)
}

/** Which times the card names and acts on; only the current limit's card has `actions`. */
export function useLimitTimes(
  actions: Pick<
    MobileNativeChatUsageLimit,
    'continueAt' | 'limitedAccount' | 'picked' | 'switchAt'
  > | null,
  resetsAt: number | undefined
) {
  const live = actions !== null
  const picked = actions?.picked ?? null
  // Continue applies at the cut's own reset, or earlier once the host says the chat moved accounts;
  // a move onto an account itself out of quota waits for that account, even past this reset.
  const movedOutOfQuota = actions?.limitedAccount !== undefined
  const resetAt =
    resetsAt !== undefined && actions?.continueAt !== undefined
      ? movedOutOfQuota
        ? actions.continueAt
        : Math.min(resetsAt, actions.continueAt)
      : (resetsAt ?? actions?.continueAt)
  const resetPassed = useUsageLimitTimePassed(picked ? undefined : resetAt, live)
  // The card names the time the host waits for.
  const shownAt = actions?.continueAt ?? resetsAt
  const sameTime = shownAt === resetAt
  const shownLaterPassed = useUsageLimitTimePassed(picked || sameTime ? undefined : shownAt, live)
  const shownPassed = sameTime ? resetPassed : shownLaterPassed
  // Continue can apply before this limit's own reset; only past both has the limit reset.
  const ownResetPassed = useUsageLimitTimePassed(
    picked || shownAt === resetsAt ? undefined : resetsAt,
    live
  )
  const pickedTryDue = useUsageLimitTimePassed(picked?.autoAt, live)
  const switchPassed = useUsageLimitTimePassed(picked ? undefined : actions?.switchAt, live)
  if (picked) {
    return {
      resetPassed: true,
      shownAt: pickedTryDue ? undefined : picked.autoAt,
      shownPassed: false,
      switchAt: undefined,
      hasReset: false
    }
  }
  return {
    resetPassed,
    shownAt,
    shownPassed,
    switchAt: switchPassed ? undefined : actions?.switchAt,
    hasReset: shownPassed && (shownAt === resetsAt || ownResetPassed)
  }
}

/** Whether a limit stands in the chat's way: not one it goes on from by itself, nor one that reset. */
export function useMobileNativeChatLimitReached(limit: MobileNativeChatUsageLimit | null): boolean {
  const passed = useUsageLimitTimePassed(
    limit?.picked ? undefined : limit?.continueAt,
    limit !== null
  )
  const continues = limit?.autoContinuePending ?? limit?.autoContinue === 'scheduled'
  return limit !== null && !continues && !passed
}

export function useMobileNativeChatUsageLimit(
  chat: Pick<
    MobileStructuredAgentSessionArgs,
    'client' | 'sessionId' | 'enabled' | 'connected' | 'hostSupport'
  >,
  journal: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalCardSubmission[]
    cursor?: AgentJournalCursor | null
    latestTurn?: AgentSessionLatestTurn | null
  },
  /** Busy: working or sending, when the cut is not the chat's last word. */
  turn: { busy: boolean; send: StructuredMobileSession['sendWithOutcome'] }
): MobileNativeChatUsageLimit | null {
  const { client, sessionId, hostSupport } = chat
  const live = chat.enabled && chat.connected
  const { items, submissions, latestTurn } = journal
  // While the chat works or sends no cut is actionable, so skip the transcript scan per chunk.
  const read = useMemo(
    () =>
      turn.busy ? null : latestNativeChatUsageLimitCut(items, submissions, undefined, latestTurn),
    [turn.busy, items, submissions, latestTurn]
  )
  const turnItemId = read?.turnItemId ?? null
  // The host alone continues the chat at its reset, or after an account switch when the reset is
  // unknown; the phone only shows and cancels that.
  const feed =
    live &&
    client &&
    sessionId &&
    turnItemId !== null &&
    hostSupport?.statusFeed === true &&
    hostSupport.usageLimitAutoContinue
      ? mobileStructuredSessionStatusFeed(client)
      : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : subscribeToNothing()),
    [feed]
  )
  const readReset = useCallback(
    () =>
      feed && sessionId
        ? usageLimitContinueResetForCut(feed.getSnapshot().get(sessionId)?.usageLimitContinue, read)
        : read?.resetsAt,
    [feed, sessionId, read]
  )
  const resetsAt = useSyncExternalStore(subscribe, readReset, readReset)
  const cut = useMemo(
    () => (read && resetsAt !== read.resetsAt ? { ...read, resetsAt } : read),
    [read, resetsAt]
  )
  const readState = useCallback(
    () =>
      feed && sessionId
        ? usageLimitAutoStateForCut(feed.getSnapshot().get(sessionId), cut)
        : undefined,
    [feed, sessionId, cut]
  )
  const state = useSyncExternalStore(subscribe, readState, readState)
  const readContinueAt = useCallback(
    () =>
      feed && sessionId
        ? usageLimitContinueAtForCut(feed.getSnapshot().get(sessionId)?.usageLimitContinue, cut)
        : cut?.resetsAt,
    [feed, sessionId, cut]
  )
  const continueAt = useSyncExternalStore(subscribe, readContinueAt, readContinueAt)
  const readSwitchAt = useCallback(
    () =>
      feed && sessionId
        ? usageLimitSwitchResetAtForCut(feed.getSnapshot().get(sessionId)?.usageLimitContinue, cut)
        : undefined,
    [feed, sessionId, cut]
  )
  const switchAt = useSyncExternalStore(subscribe, readSwitchAt, readSwitchAt)
  const readLimitedAccount = useCallback(
    () =>
      feed && sessionId
        ? usageLimitLimitedAccountForCut(feed.getSnapshot().get(sessionId)?.usageLimitContinue, cut)
        : undefined,
    [feed, sessionId, cut]
  )
  const limitedAccount = useSyncExternalStore(subscribe, readLimitedAccount, readLimitedAccount)
  const readPick = useCallback(
    () =>
      feed && sessionId
        ? usageLimitPickForTurn(feed.getSnapshot().get(sessionId), turnItemId)
        : undefined,
    [feed, sessionId, turnItemId]
  )
  const pick = useSyncExternalStore(subscribe, readPick, readPick)
  const isPicked = pick !== undefined
  const pickedAutoAt = pick?.autoAt
  // The host publishes no state for a cut it can't schedule and republishes one that ages out.
  const kind = nativeChatUsageLimitAutoContinueKind(state, { schedulable: true, localHost: false })
  // The chat's last options answer predates the cut (the host says no until one exists), so ask
  // now; the host also says no while the journal moves under its read, so ask again at each cursor.
  const asked =
    turnItemId === null ? null : JSON.stringify([turnItemId, journal.cursor?.sequence ?? null])
  const [switchAnswer, setSwitchAnswer] = useState<{
    turnItemId: string
    canSwitch: boolean
    canSwitchAntigravity: boolean
  } | null>(null)
  useEffect(() => {
    if (!live || !client || !sessionId || asked === null || turnItemId === null) {
      return
    }
    let current = true
    const answer = (canSwitch: boolean, canSwitchAntigravity: boolean): void => {
      if (current) {
        setSwitchAnswer({ turnItemId, canSwitch, canSwitchAntigravity })
      }
    }
    callAgentSession(client, 'agentSession.options', { sessionId }).then(
      (result) =>
        answer(result.canSwitchAccount === true, result.canSwitchAntigravityAccount === true),
      () => answer(false, false)
    )
    return () => {
      current = false
    }
  }, [live, client, sessionId, asked, turnItemId])
  // Held past the reply until the feed shows the change, so the switch does not bounce back.
  const [pending, setPending] = useState<{
    turnItemId: string
    on: boolean
    from: string | undefined
    token: object
    replied?: true
  } | null>(null)
  // Spent once the host replied and the feed shows the change, so a later change from elsewhere
  // shows as is (React's adjust-state-while-rendering pattern, not an effect).
  const landed = pending?.replied === true && state !== pending.from
  if (landed) {
    setPending(null)
  }
  const autoContinuePending = pending?.turnItemId === turnItemId && !landed ? pending.on : null
  const canCancel = hostSupport?.usageLimitContinueCancel === true
  const canResume = hostSupport?.usageLimitContinueResume === true
  const setAutoContinue = useCallback(
    async (on: boolean): Promise<boolean> => {
      // Read the feed now: the schedule may have changed since this row last rendered. Only a cut
      // the person cancelled re-arms; a failed one stays off.
      const from = readState()
      if (
        autoContinuePending !== null ||
        !client ||
        !sessionId ||
        cut?.resetsAt === undefined ||
        from !== (on ? 'cancelled' : 'scheduled')
      ) {
        return false
      }
      const changed = cut.turnItemId
      // Only this change's own entry clears: a later flip of the same cut keeps its own.
      const token = {}
      const mine = { turnItemId: changed, on, from, token }
      const clear = (): void => setPending((current) => (current?.token === token ? null : current))
      setPending(mine)
      try {
        await callAgentSession(
          client,
          on ? 'agentSession.resumeUsageLimitContinue' : 'agentSession.cancelUsageLimitContinue',
          { sessionId, turnItemId: changed, resetsAt: cut.resetsAt }
        )
        setPending((current) => (current?.token === token ? { ...mine, replied: true } : current))
        // A host that took the change but never republishes it must not hold the switch.
        setTimeout(clear, PENDING_PUBLISH_MS)
        return true
      } catch {
        clear()
        return false
      }
    },
    [autoContinuePending, client, sessionId, cut, readState]
  )
  const { send } = turn
  const continuationCapable = hostSupport?.sendUsageLimitContinuation === true
  const continueNow = useCallback(() => {
    if (turnItemId === null) {
      return
    }
    // A host that knows the cut refuses it once the chat has moved on; older hosts take a plain message.
    void send(
      NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
      [],
      undefined,
      undefined,
      undefined,
      continuationCapable ? { usageLimitContinuationOfTurnItemId: turnItemId } : {}
    )
  }, [send, turnItemId, continuationCapable])
  const agyAccounts = useMemo(
    () =>
      client && sessionId && hostSupport?.phoneProviderAccountSwitch === true
        ? antigravityChatAccounts(client, sessionId)
        : null,
    [client, sessionId, hostSupport?.phoneProviderAccountSwitch]
  )
  return useMemo(() => {
    if (turnItemId === null) {
      return null
    }
    return {
      turnItemId,
      autoContinue: kind === 'off' ? null : kind,
      continueAt,
      waitsUntil: state === undefined ? undefined : continueAt,
      switchAt: state === 'scheduled' ? switchAt : undefined,
      limitedAccount,
      picked: isPicked ? { autoAt: pickedAutoAt } : null,
      setAutoContinue:
        (state === 'scheduled' && canCancel) || (state === 'cancelled' && canResume)
          ? setAutoContinue
          : null,
      autoContinuePending,
      // A re-ask at a later cursor keeps this cut's last answer, so the row never blanks out.
      canSwitchAccount:
        switchAnswer?.turnItemId === turnItemId ? switchAnswer.canSwitch : live ? undefined : false,
      antigravityAccounts:
        live && switchAnswer?.turnItemId === turnItemId && switchAnswer.canSwitchAntigravity
          ? agyAccounts
          : null,
      continueNow
    }
  }, [
    turnItemId,
    kind,
    state,
    continueAt,
    switchAt,
    limitedAccount,
    isPicked,
    pickedAutoAt,
    canCancel,
    canResume,
    setAutoContinue,
    autoContinuePending,
    switchAnswer,
    live,
    agyAccounts,
    continueNow
  ])
}
