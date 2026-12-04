import { useState } from 'react'
import type {
  MobileWebShellSessionEffect,
  MobileWebShellUpdateNotice
} from './mobile-web-shell-session-contract'
import { runShellEffect, type ShellEffectContext } from './mobile-web-shell-session-effects'

// One episode per failed update, kept while the reducer's notice stays set: a dismissal outlives a
// same-document remount, and ordinary steps keep its identity so they cause no render.
export type UpdateNoticeEpisode = {
  readonly notice: MobileWebShellUpdateNotice
  readonly dismissed: boolean
  // Dismisses only this episode, so a callback captured earlier cannot dismiss a later one or another host's.
  readonly dismiss: () => void
}

type ShellUpdateCheck = {
  // Follow the reducer's notice after each step; a new episode starts only when none is open.
  readonly follow: (notice: MobileWebShellUpdateNotice | null) => void
  // A host or input replacement starts with no episode.
  readonly reset: () => void
  // Run one effect. Overlapping manifest reads share a flow (a resume asks again without restarting
  // it), so only the newest read may report or keep its reply; a late older one could reverse it.
  readonly run: (effect: MobileWebShellSessionEffect, context: ShellEffectContext) => Promise<void>
}

export function useShellUpdateCheck(): readonly [UpdateNoticeEpisode | null, ShellUpdateCheck] {
  const [episode, setEpisode] = useState<UpdateNoticeEpisode | null>(null)
  const [check] = useState((): ShellUpdateCheck => {
    let reads = 0
    const open = (notice: MobileWebShellUpdateNotice): UpdateNoticeEpisode => {
      const dismiss = (): void =>
        setEpisode((shown) => (shown?.dismiss === dismiss ? { ...shown, dismissed: true } : shown))
      return { notice, dismissed: false, dismiss }
    }
    return {
      follow: (notice) =>
        setEpisode((shown) =>
          notice === null ? null : shown?.notice === notice ? shown : open(notice)
        ),
      reset: () => setEpisode(null),
      run: (effect, context) => {
        if (effect.kind !== 'read-manifest') {
          return runShellEffect(effect, context)
        }
        reads += 1
        const read = reads
        const latest = (): boolean => read === reads
        const kept = context.manifest
        return runShellEffect(effect, {
          ...context,
          send: (event) => {
            if (latest()) {
              context.send(event)
            }
          },
          manifest: {
            get current() {
              return kept.current
            },
            set current(reply) {
              if (latest()) {
                kept.current = reply
              }
            }
          }
        })
      }
    }
  })
  return [episode, check]
}

type ShellBanner = { readonly message: string; readonly tone: 'failure' | 'notice' }

// The one banner slot above a ready page: a failed update first, else the route's notice. A dismissal hides
// the slot for that document, keyed by session id so a new generation's refusal still appears. A dismissed
// update episode also stays hidden through remounts, and holds the slot until it ends.
export function useShellBanner(slot: {
  readonly sessionId: string | null
  readonly update: UpdateNoticeEpisode | null
  readonly updateMessages: Readonly<Record<MobileWebShellUpdateNotice, string>>
  readonly routeNotice: string | undefined
}): readonly [ShellBanner | null, () => void] {
  const { sessionId, update, routeNotice } = slot
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const hidden = sessionId === null || dismissedFor === sessionId || update?.dismissed === true
  const banner: ShellBanner | null = hidden
    ? null
    : update
      ? { message: slot.updateMessages[update.notice], tone: 'failure' }
      : routeNotice
        ? { message: routeNotice, tone: 'notice' }
        : null
  const dismiss = (): void => {
    setDismissedFor(sessionId)
    update?.dismiss()
  }
  return [banner, dismiss]
}
