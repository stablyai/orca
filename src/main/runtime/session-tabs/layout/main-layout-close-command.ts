// COMPAT(session-tabs-clients): translates session.tabs closes into layout commands; remove once no supported client (phone or older desktop) speaks session.tabs.
// CLI/phone closes share main's closePane or closeTabs command; stop ended terminals here because layout close itself stops none.

import type { RuntimeSessionTabCloseReason } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  LayoutCommandRunOptions,
  WindowLayoutCommand
} from '../../terminal/layout/runtime-layout-apply'
import type { ExplicitCloseStop } from '../terminal-retirement/explicit-terminal-close-pty-stops'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'

const NO_STOP: ExplicitCloseStop = { stopped: false }

export type MainLayoutCloseHost = {
  /** Every pane of a tab main owns, in pane order. */
  panesOfTab: (tabId: string) => { leafId: string; ptyId: string | null }[]
  applyLayoutCommand: (
    command: WindowLayoutCommand,
    run?: Pick<LayoutCommandRunOptions, 'admit'>
  ) => Promise<LayoutApplyReply>
  stop: (ptyIds: string[], addressedPtyId: string) => Promise<ExplicitCloseStop>
  /** Keeps the terminals out of placement until the close, their stop included, settles. */
  whileClosing: <T>(ptyIds: string[], close: () => Promise<T>) => Promise<T>
  /** The tab's saved remote session id, which a relay may still run with no pane bound to it. */
  remoteSessionIdOf: (tabId: string) => string | undefined
  /** Set by a close whose handle may name an ended process, which must not end any other. */
  liveness?: {
    /** Whether its host certified the terminal exited; lost contact is not that. */
    exited: (ptyId: string) => boolean
    /** The tab's panes that have a process starting or connected, by leaf id. */
    activePanes: (tabId: string) => ReadonlyMap<string, 'starting' | 'connected'>
    /** Those of the terminals its host's inventory proves absent; none when it did not answer. */
    readAbsent: (ptyIds: string[]) => Promise<ReadonlySet<string>>
  }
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
  /** Asked at the layout commit; false keeps the pane and its terminal ('kept'). */
  stillWanted?: () => boolean
}

export type MainLayoutClose = {
  /** 'gone': a concurrent close already took the tab or pane, so this one changed nothing. */
  outcome: 'closed' | 'gone' | 'kept'
  closesTab: boolean
  /** How the addressed terminal's stop ended; NO_STOP with no addressed terminal. */
  addressedStop: ExplicitCloseStop
}

/**
 * Closes the pane, or its tab, in main's layout. Null when main's layout holds no such pane. A
 * pinned tab refuses (`terminal_tab_pinned`) unless forced; any other refusal throws its code.
 * With `liveness`, closing a pane that shows no running process refuses if a process came to it
 * meanwhile, or if another pane it would close is not proven ended. A start already under way in
 * the pane when the close was asked for is cancelled, not refused.
 */
export function closeInMainLayout(
  host: MainLayoutCloseHost,
  target: MainLayoutCloseTarget
): Promise<MainLayoutClose | null> {
  if (!target.stopEnded) {
    return closeAndStop(host, target)
  }
  const closing = host
    .panesOfTab(target.tabId)
    .filter(({ leafId }) => target.wholeTab || leafId === target.leafId)
    .map(({ ptyId }) => ptyId)
  return host.whileClosing(
    [...closing, target.addressedPtyId].filter((ptyId) => typeof ptyId === 'string'),
    () => closeAndStop(host, target)
  )
}

async function closeAndStop(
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
  const { liveness } = host
  const guard = liveness && (!addressedPtyId || liveness.exited(addressedPtyId)) ? liveness : null
  // A start already under way when the close was asked for is the close's to cancel.
  const cancelsStart = guard?.activePanes(target.tabId).get(target.leafId) === 'starting'
  let refused: 'terminal_handle_stale' | 'terminal_tab_live' | null = null
  const unprovenPtyIds =
    guard && closesTab
      ? panes.flatMap(({ leafId, ptyId }) =>
          ptyId && leafId !== target.leafId && !guard.exited(ptyId) ? [ptyId] : []
        )
      : []
  const absent = guard && unprovenPtyIds.length > 0 ? await guard.readAbsent(unprovenPtyIds) : null
  // Judged as main writes the close: a process can start while the command waits its turn.
  const admit = ({ exited, activePanes }: NonNullable<typeof guard>): boolean => {
    const ended = (ptyId: string): boolean => exited(ptyId) || absent?.has(ptyId) === true
    const now = host.panesOfTab(target.tabId)
    const current = now.find((entry) => entry.leafId === target.leafId)
    const active = activePanes(target.tabId)
    const addressed = active.get(target.leafId)
    if (
      current?.ptyId !== pane.ptyId ||
      (addressed && !(cancelsStart && addressed === 'starting'))
    ) {
      refused = 'terminal_handle_stale'
    } else if (
      closesTab &&
      ([...active.keys()].some((leafId) => leafId !== target.leafId) ||
        now.some(
          ({ leafId, ptyId }) =>
            leafId !== target.leafId &&
            (!panes.some((entry) => entry.leafId === leafId) || (ptyId !== null && !ended(ptyId)))
        ) ||
        // A sole pane's saved session is its own, and ends with it.
        (panes.length > 1 && dormant.some((id) => id !== pane.ptyId && !exited(id))))
    ) {
      refused = 'terminal_tab_live'
    }
    return refused === null
  }
  let kept = false
  const admitsClose = (): boolean => {
    kept = target.stillWanted?.() === false
    return !kept && (!guard || admit(guard))
  }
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
        },
    guard || target.stillWanted ? { admit: admitsClose } : undefined
  )
  if (kept) {
    return { outcome: 'kept', closesTab, addressedStop: NO_STOP }
  }
  if (refused) {
    throw new Error(refused)
  }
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
  // A pane listed with no terminal can still bind one its host has not reported: the close owes its stop.
  const endedPtyId =
    addressedPtyId ?? (pane.ptyId && !guard?.exited(pane.ptyId) ? pane.ptyId : null)
  const ended = closesTab
    ? [...new Set([...panes.flatMap((entry) => (entry.ptyId ? [entry.ptyId] : [])), ...dormant])]
    : endedPtyId
      ? [endedPtyId]
      : []
  // Every terminal the close ends stops here, addressed or not.
  const stopAddress = addressedPtyId ?? ended[0]
  const stop = target.stopEnded && stopAddress ? await host.stop(ended, stopAddress) : NO_STOP
  return { outcome: 'closed', closesTab, addressedStop: addressedPtyId ? stop : NO_STOP }
}
