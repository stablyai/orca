import { useLayoutEffect, useRef, useState } from 'react'
import type {
  MobileWebShellSessionEffect,
  MobileWebShellSessionState,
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

// What the banner slot may attach to: the ready document of the current host and input, and its open episode.
export type ShellNoticeSlot = {
  readonly scope: string
  readonly sessionId: string
  readonly generation: string
  readonly update: UpdateNoticeEpisode | null
}

type ShellUpdateCheck = {
  // Follow the reducer's notice after each step, given the notice before it. The two change together, so a
  // new episode is made only on the step where the notice appears.
  readonly follow: (
    notice: MobileWebShellUpdateNotice | null,
    before: MobileWebShellUpdateNotice | null
  ) => void
  // A host or input replacement starts with no episode.
  readonly reset: (scope: string) => void
  // Run one effect. Overlapping manifest reads share a flow (a resume asks again without restarting
  // it), so only the newest read may report or keep its reply; a late older one could reverse it.
  readonly run: (effect: MobileWebShellSessionEffect, context: ShellEffectContext) => Promise<void>
}

type HeldEpisode = { readonly scope: string; readonly episode: UpdateNoticeEpisode | null }

export function useShellUpdateCheck(
  scope: string,
  state: MobileWebShellSessionState
): readonly [ShellNoticeSlot | null, ShellUpdateCheck] {
  const [held, setHeld] = useState<HeldEpisode>({ scope, episode: null })
  const [check] = useState((): ShellUpdateCheck => {
    let reads = 0
    const open = (notice: MobileWebShellUpdateNotice): UpdateNoticeEpisode => {
      const dismiss = (): void =>
        setHeld((now) =>
          now.episode?.dismiss === dismiss
            ? { ...now, episode: { ...now.episode, dismissed: true } }
            : now
        )
      return { notice, dismissed: false, dismiss }
    }
    return {
      follow: (notice, before) => {
        // Made outside the updater, which must stay pure because React may run it more than once.
        const fresh = notice !== null && notice !== before ? open(notice) : null
        setHeld((now) => {
          const episode =
            notice === null ? null : now.episode?.notice === notice ? now.episode : fresh
          return episode === now.episode ? now : { ...now, episode }
        })
      },
      reset: (next) =>
        setHeld((now) =>
          now.scope === next && now.episode === null ? now : { scope: next, episode: null }
        ),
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
  // The passive reset lands one render after a host or input replacement; until then the old document and
  // episode are masked rather than shown under the new one.
  const slot =
    held.scope === scope && state.kind === 'ready'
      ? {
          scope,
          sessionId: state.sessionId,
          generation: state.generationDirectory,
          update: held.episode
        }
      : null
  return [slot, check]
}

type ShellBanner = { readonly message: string; readonly tone: 'failure' | 'notice' }

// The one banner slot above a ready page: an open update episode first, even once dismissed, else the route's
// notice. A route-only dismissal is keyed by session id, so a new generation's refusal still appears.
// Dismissing an update also remembers the route notice pending then, so that same notice stays hidden for the
// generation, through a remount and the update's recovery; a different notice or a new generation shows.
export function useShellBanner(
  slot: ShellNoticeSlot | null,
  updateMessages: Readonly<Record<MobileWebShellUpdateNotice, string>>,
  routeNotice: string | undefined
): readonly [ShellBanner | null, () => void] {
  const [routeDismissedFor, setRouteDismissedFor] = useState<string | null>(null)
  const [heldRoute, setHeldRoute] = useState<string | null>(null)
  const update = slot?.update ?? null
  const routeKey =
    slot && routeNotice ? JSON.stringify([slot.scope, slot.generation, routeNotice]) : null
  const routeHidden = routeDismissedFor === slot?.sessionId || heldRoute === routeKey
  const banner: ShellBanner | null =
    slot === null
      ? null
      : update
        ? update.dismissed
          ? null
          : { message: updateMessages[update.notice], tone: 'failure' }
        : routeNotice && !routeHidden
          ? { message: routeNotice, tone: 'notice' }
          : null
  // What this render shows. A callback captured for any other host or input, document, generation, episode or
  // notice is stale and writes nothing.
  const identity =
    slot && banner
      ? [slot.scope, slot.sessionId, slot.generation, update?.dismiss, banner.message, routeNotice]
      : null
  const committed = useRef<typeof identity>(null)
  useLayoutEffect(() => {
    committed.current = identity
  })
  const dismiss = (): void => {
    const live = committed.current
    if (slot === null || identity === null || live === null) {
      return
    }
    if (identity.some((part, index) => part !== live[index])) {
      return
    }
    if (update === null) {
      setRouteDismissedFor(slot.sessionId)
      return
    }
    if (routeKey !== null) {
      setHeldRoute(routeKey)
    }
    update.dismiss()
  }
  return [banner, dismiss]
}
