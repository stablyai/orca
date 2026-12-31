export type PageBackConsumer = () => boolean

// One LIFO stack per page client matches native BackHandler false-fallthrough. Publish shell claim changes only on empty/nonempty edges so stacked sheets cannot flicker native key registration.
// A screen pop sits below its own guards. A page layout's pop sits below every screen's guards.
export type PageBackHold = Readonly<{
  scope: string | null
  placement: 'top' | 'screen-guard' | 'default-pop'
}>

type PageBackConsumers = {
  readonly claim: (consumer: PageBackConsumer, hold?: PageBackHold) => () => void
  readonly press: () => void
  // True when a press on the screen `scope` would only pop the page's stack: no sheet, leave guard or bare claim above it.
  readonly popsStack: (scope: string | null) => boolean
  // Reassert held state after init because ready clears the shell claim; when unheld, its false state is already established and needs no extra frame.
  readonly reassert: () => void
  readonly clear: () => void
}

export function createPageBackConsumers(args: {
  // Publish empty/nonempty edges and held reassertions, not each consumer’s lifetime.
  publishClaim: (claimed: boolean) => void
  // Return an unhandled press to native navigation; a sheet may have closed after claiming it.
  onUnclaimed: () => void
}): PageBackConsumers {
  const held: { consumer: PageBackConsumer; hold: PageBackHold | null }[] = []

  function publish(before: number): void {
    if ((before === 0) !== (held.length === 0)) {
      args.publishClaim(held.length > 0)
    }
  }

  return {
    claim: (consumer, hold) => {
      const entry = { consumer, hold: hold ?? null }
      const before = held.length
      // A late draft guard belongs below open sheets but above default navigation.
      const guard =
        hold && hold.placement !== 'top'
          ? held.findIndex(
              (other) =>
                other.hold?.placement !== 'default-pop' &&
                (hold.placement === 'default-pop' || other.hold?.placement !== 'screen-guard') &&
                (hold.scope === null ||
                  other.hold?.scope === hold.scope ||
                  other.hold?.scope === null)
            )
          : -1
      held.splice(guard === -1 ? held.length : guard, 0, entry)
      publish(before)
      return () => {
        const at = held.indexOf(entry)
        if (at === -1) {
          return
        }
        const heldBefore = held.length
        held.splice(at, 1)
        publish(heldBefore)
      }
    },
    // Walk a copy so a handler disposing itself cannot skip the consumer beneath it.
    press: () => {
      if (!held.toReversed().some((entry) => entry.consumer())) {
        args.onUnclaimed()
      }
    },
    // A screen under it lets the press fall through, however late it claimed.
    popsStack: (scope) =>
      held
        .toReversed()
        .find((entry) => (entry.hold?.scope ?? null) === null || entry.hold?.scope === scope)?.hold
        ?.placement === 'default-pop',
    reassert: () => {
      if (held.length > 0) {
        args.publishClaim(true)
      }
    },
    clear: () => {
      const before = held.length
      held.length = 0
      publish(before)
    }
  }
}
