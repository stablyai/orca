import type {
  BrowserGuestIdleDiscardRequest,
  BrowserGuestVisibilityReport
} from '#shared/browser/guest-lifecycle/browser-guest-discard-protection'

/** One page's current visibility episode, as Memory Saver's scheduler tracks it. */
export type IdleDiscardEpisode = {
  rendererId: number
  guestId: number
  generation: number
  visible: boolean | null
  visibilityKnown: boolean
  revisits: number
  /** Awake-clock time the page went hidden; the deadline follows the live Memory Saver hours. */
  hiddenAt: number | null
  consumed: boolean
  /** Sent because system memory ran critically low, before its Memory Saver hours were up. */
  urgent: boolean
  /** Refused an urgent free this hidden episode; it still gets its normal Memory Saver attempt. */
  urgentRefused: boolean
  /** Sent because live hidden guests exceeded the LRU cap, before its Memory Saver hours were up. */
  overflow: boolean
  /** Refused an LRU-overflow free this hidden episode; it still gets its normal Memory Saver attempt. */
  overflowRefused: boolean
  /** Re-armed while a request was in flight; that request's refusal makes the page wait again. */
  rearmOnRefusal?: boolean
  /** Counts the requests sent this visibility episode; each request's token carries its number. */
  attempt: number
  send: (request: BrowserGuestIdleDiscardRequest) => void
}

/** Hidden, not yet sent or freed this episode, and not revisited too often to be worth freeing. */
export function isWaitingHiddenEpisode(
  episode: IdleDiscardEpisode
): episode is IdleDiscardEpisode & { hiddenAt: number } {
  return (
    episode.visibilityKnown &&
    episode.visible === false &&
    episode.revisits <= 15 &&
    !episode.consumed &&
    episode.hiddenAt !== null
  )
}

export function nextIdleDiscardEpisode(
  previous: IdleDiscardEpisode | undefined,
  report: BrowserGuestVisibilityReport,
  rendererId: number,
  now: () => number,
  send: IdleDiscardEpisode['send']
): IdleDiscardEpisode {
  const visible = report.visible ?? previous?.visible ?? null
  const sameVisibility = previous?.visible === visible
  const rearmed = sameVisibility && previous?.rearmOnRefusal === true
  return {
    rendererId,
    guestId: report.webContentsId,
    generation: report.generation,
    visible,
    visibilityKnown: report.visible !== null,
    revisits:
      (previous?.revisits ?? 0) +
      (previous && previous.visible === false && visible === true ? 1 : 0),
    hiddenAt: sameVisibility ? (previous?.hiddenAt ?? null) : visible === false ? now() : null,
    consumed: sameVisibility && !rearmed && previous?.consumed === true,
    urgent: false,
    urgentRefused: sameVisibility && !rearmed && previous?.urgentRefused === true,
    overflow: false,
    overflowRefused: sameVisibility && !rearmed && previous?.overflowRefused === true,
    attempt: previous?.attempt ?? 0,
    send
  }
}
