// COMPAT(session-tabs-clients): translates session.tabs closes into layout commands; remove once no supported client (phone or older desktop) speaks session.tabs.
// CLI/phone closes share main's closePane or closeTabs command; stop ended terminals here because layout close itself stops none.

import type { RuntimeSessionTabCloseReason } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
// Type-only: the stops module sits late in the runtime's class chain, and this runs early in it.
import type {
  ExplicitCloseStop,
  OwedPtyIncarnations
} from '../terminal-retirement/explicit-terminal-close-pty-stops'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'

const NO_STOP: ExplicitCloseStop = { stopped: false }
/** Per runtime: the PTY incarnations closes took out of layout whose stop has not settled. */
const closingPtys = new WeakMap<object, Set<OwedPtyIncarnations>>()

/** A census between the layout write and the PTY's exit must not place it in a new tab (#69743). */
export function isMainLayoutPtyClosing(
  runtime: object,
  ptyId: string,
  incarnationId: PtyIncarnationId | null | undefined
): boolean {
  for (const owed of closingPtys.get(runtime) ?? []) {
    const expected = owed.get(ptyId)
    if (
      owed.has(ptyId) &&
      (expected == null || incarnationId == null || expected === incarnationId)
    ) {
      return true
    }
  }
  return false
}

export type MainLayoutCloseHost = {
  /** Fences the ended terminals out of placement until their stop settles. */
  stopFence?: { runtime: object; capture: (ptyIds: readonly string[]) => OwedPtyIncarnations }
  /** Every pane of a tab main owns, in pane order. */
  panesOfTab: (tabId: string) => { leafId: string; ptyId: string | null }[]
  applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
  stop: (
    ptyIds: string[],
    addressedPtyId: string,
    owed?: OwedPtyIncarnations
  ) => Promise<ExplicitCloseStop>
  /** The tab's saved remote session id, which a relay may still run with no pane bound to it. */
  remoteSessionIdOf: (tabId: string) => string | undefined
}

export type MainLayoutCloseTarget = {
  worktreeId: string
  tabId: string
  leafId: string
  /** The whole tab, not just the pane; a tab's last pane closes its tab either way. */
  wholeTab: boolean
  /** A confirmed close (a phone's force): a pinned tab closes too. */
  force?: boolean
  /** The terminal the close addresses; absent, the pane's bound terminal. */
  addressedPtyId?: string | null
  /** False when the caller stops the terminals itself, or a lifecycle echo must not stop them. */
  stopEnded: boolean
  /** 'user' keeps the tab for reopen; a lifecycle close (its terminal ended) does not. */
  recordClose: RuntimeSessionTabCloseReason
}

export type MainLayoutClose = {
  /** 'gone': a concurrent close already took the tab or pane, so this one changed nothing. */
  outcome: 'closed' | 'gone'
  closesTab: boolean
  /** How the addressed terminal's stop ended; NO_STOP with no addressed terminal. */
  addressedStop: ExplicitCloseStop
}

/**
 * Closes the pane, or its tab, in main's layout. Null when main's layout holds no such pane. A
 * pinned tab refuses (`terminal_tab_pinned`) unless forced; any other refusal throws its code.
 */
export async function closeInMainLayout(
  host: MainLayoutCloseHost,
  target: MainLayoutCloseTarget
): Promise<MainLayoutClose | null> {
  const panes = host.panesOfTab(target.tabId)
  // Read before the close drops it. Only an SSH relay id is a durable identity worth a stop.
  const remoteSessionId = host.remoteSessionIdOf(target.tabId)
  const dormant = remoteSessionId && parseAppSshPtyId(remoteSessionId) ? [remoteSessionId] : []
  const pane = panes.find((entry) => entry.leafId === target.leafId)
  if (!pane) {
    return null
  }
  const closesTab = target.wholeTab || panes.length <= 1
  const addressedPtyId = target.addressedPtyId === undefined ? pane.ptyId : target.addressedPtyId
  const ended = closesTab
    ? [...new Set([...panes.flatMap((entry) => (entry.ptyId ? [entry.ptyId] : [])), ...dormant])]
    : addressedPtyId
      ? [addressedPtyId]
      : []
  // Every terminal the close ends stops here, addressed or not.
  const stopAddress = target.stopEnded ? (addressedPtyId ?? ended[0]) : undefined
  const owed = stopAddress ? host.stopFence?.capture(ended) : undefined
  let closing: Set<OwedPtyIncarnations> | undefined
  if (host.stopFence && owed?.size) {
    closing = closingPtys.get(host.stopFence.runtime) ?? new Set()
    closing.add(owed)
    closingPtys.set(host.stopFence.runtime, closing)
  }
  try {
    const reply = await host.applyLayoutCommand(
      closesTab
        ? {
            type: 'closeTabs',
            workspace: target.worktreeId,
            tabIds: [target.tabId],
            // Unforced closes keep a pinned tab, as the window-era closes refused it.
            refusePinned: !target.force,
            recordClose: target.recordClose
          }
        : {
            type: 'closePane',
            workspace: target.worktreeId,
            tabId: target.tabId,
            leafId: target.leafId
          }
    )
    if (!reply.ok) {
      if (reply.code === 'tab_not_found' || reply.code === 'pane_not_found') {
        return { outcome: 'gone', closesTab, addressedStop: NO_STOP }
      }
      // A refusal changed nothing: a deliberate freeze, say.
      throw new Error(reply.code)
    }
    if (reply.result.refused?.some((entry) => entry.code === 'tab_pinned')) {
      throw new Error('terminal_tab_pinned')
    }
    const stop = stopAddress ? await host.stop(ended, stopAddress, owed) : NO_STOP
    return { outcome: 'closed', closesTab, addressedStop: addressedPtyId ? stop : NO_STOP }
  } finally {
    if (owed) {
      closing?.delete(owed)
    }
  }
}
