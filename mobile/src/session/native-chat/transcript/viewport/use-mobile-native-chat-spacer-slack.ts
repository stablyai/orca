import { useInsertionEffect, useState } from 'react'
import { scrollWritesStopMomentum } from './mobile-native-chat-scroll-motion'

export type MobileNativeChatSpacerSlack = {
  /** Before anything reads the new layout: rows shorter than their estimate must not clamp the scroll. */
  reserve: (spacer: number) => void
  /** Each layout before paint; true when rows drawn below the reader need a scroll write to keep the place. */
  layout: (box: HTMLElement | null, spacer: number, moving: boolean) => boolean
  /** The scroll came to rest: true if there was slack to give back. */
  release: () => boolean
  /** Stops a reader who passes the chat's real end, into slack left under it. */
  landAtEnd: <S extends { scrollTop: number; readonly scrollHeight: number }>(
    s: S,
    write: (s: S, to: number) => void
  ) => void
}

/**
 * Rows drawn below the reader rarely match their estimate in the spacer. On WebKit a scroll write
 * would stop the fling, so a margin under the rows takes the difference until the scroll rests.
 */
export function createMobileNativeChatSpacerSlack(): MobileNativeChatSpacerSlack {
  let box: HTMLElement | null = null
  let lastDrawn: Element | null = null
  let spacer = 0
  let slack = 0
  let margin = 0
  const draw = (next: number): void => {
    if (box && next !== margin) {
      box.style.marginBottom = next === 0 ? '' : `${next}px`
    }
    margin = next
  }
  const set = (next: number): void => {
    slack = next
    draw(next)
  }
  const release = (): boolean => {
    const had = slack !== 0
    set(0)
    return had
  }
  return {
    reserve: (nextSpacer) => {
      if (nextSpacer < spacer && scrollWritesStopMomentum()) {
        draw(slack + spacer - nextSpacer)
      }
    },
    layout: (nextBox, nextSpacer, moving) => {
      const estimated = spacer - nextSpacer
      spacer = nextSpacer
      if (!scrollWritesStopMomentum()) {
        return estimated > 0
      }
      if (nextBox !== box) {
        box = nextBox
        lastDrawn = null
        slack = 0
        margin = 0
      }
      const was = lastDrawn
      lastDrawn = box?.lastElementChild ?? null
      if (!moving) {
        set(0)
        return false
      }
      if (!box || estimated <= 0) {
        return false
      }
      if (was?.parentNode !== box) {
        // The window jumped to other rows: there is no place to keep.
        set(0)
        return false
      }
      const actual = box.getBoundingClientRect().bottom - was.getBoundingClientRect().bottom
      const next = slack + estimated - actual
      const fits = nextSpacer + next > -0.5
      set(fits && Math.abs(next) >= 0.5 ? next : 0)
      return !fits
    },
    release,
    landAtEnd: (s, write) => {
      if (spacer === 0 && slack > 0 && -s.scrollTop <= slack) {
        const { scrollTop, scrollHeight } = s
        set(0)
        // A pinned message's room can stand in for the slack, so give back only what the chat lost.
        write(s, scrollTop + scrollHeight - s.scrollHeight)
      }
    }
  }
}

/** The slack below the list's rows, reserved before layout effects can read a shorter chat. */
export function useMobileNativeChatSpacerSlack(spacer: number): MobileNativeChatSpacerSlack {
  const [slack] = useState(createMobileNativeChatSpacerSlack)
  useInsertionEffect(() => slack.reserve(spacer))
  return slack
}
