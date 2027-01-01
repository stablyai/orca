import { useCallback, useEffect } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { AgentDotState } from '../../worktree/agent-lineage/agent-row-display'
import { mobileStructuredSessionStatusFeed } from '../native-chat/agent-session/mobile-structured-session-status-feed'
import type { MobileSessionTab } from './mobile-session-tabs'

/** A close that asks first: one that would stop an agent mid-turn or mid-question, one that would delete
 *  an unsent message, or a batch of finished tabs. */
export type MobileSessionTabStop = {
  tabs: readonly MobileSessionTab[]
  title: string
  kind: 'working' | 'waiting' | 'unsent' | 'finished'
  /** An unsent message goes with the tabs. */
  unsent: boolean
}

/** Whether closing an agent in this state stops it mid-turn or mid-question; failed or finished agents just close. */
export function mobileSessionTabStopKind(
  state: AgentDotState | undefined
): 'working' | 'waiting' | null {
  switch (state) {
    case 'working':
    case 'monitoring':
      return 'working'
    case 'waiting':
    case 'blocked':
    case 'permission':
      return 'waiting'
    case 'done':
    case 'failed':
    case 'idle':
    case 'interrupted':
    case 'unconfirmed':
    case 'unverifiable':
    case undefined:
      return null
  }
}

/** Chats whose close only hides the tab (the host's `runsForBot`). */
export function mobileSessionTabKeepsRunning(
  client: RpcClient | null,
  tab: MobileSessionTab
): boolean {
  return (
    tab.type === 'agent-session' &&
    client !== null &&
    mobileStructuredSessionStatusFeed(client).getSnapshot().get(tab.sessionId)
      ?.keepRunningOnClose === true
  )
}

/** Whether closing these tabs stops an active agent or loses an unsent message; the confirm's payload, or null. */
export function mobileSessionTabStopPrompt(
  closing: readonly { tab: MobileSessionTab; title: string; dotState: AgentDotState | undefined }[],
  keepsRunningOnClose: (tab: MobileSessionTab) => boolean,
  holdsUnsent: (tab: MobileSessionTab) => boolean
): MobileSessionTabStop | null {
  const running = closing.find(
    (row) => !keepsRunningOnClose(row.tab) && mobileSessionTabStopKind(row.dotState) !== null
  )
  const unsent = closing.find((row) => holdsUnsent(row.tab))
  const named = running ?? unsent
  return named
    ? {
        tabs: closing.map((row) => row.tab),
        title: named.title,
        kind: (running && mobileSessionTabStopKind(running.dotState)) ?? 'unsent',
        unsent: unsent !== undefined
      }
    : null
}

/** Subscribes to the status feed only when the tab list holds a chat tab, and reports whether closing a tab keeps it running. */
export function useMobileSessionKeepRunningOnClose(
  client: RpcClient | null,
  tabs: readonly { tab: MobileSessionTab }[]
): (tab: MobileSessionTab) => boolean {
  const hasAgentSessionTab = tabs.some((row) => row.tab.type === 'agent-session')
  useEffect(
    () =>
      client && hasAgentSessionTab
        ? mobileStructuredSessionStatusFeed(client).subscribe(() => {})
        : undefined,
    [client, hasAgentSessionTab]
  )
  return useCallback((tab: MobileSessionTab) => mobileSessionTabKeepsRunning(client, tab), [client])
}
