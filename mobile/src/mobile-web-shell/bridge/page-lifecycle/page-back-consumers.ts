export type PageBackConsumer = () => boolean

// One LIFO stack per page client matches native BackHandler false-fallthrough. Publish shell claim changes only on empty/nonempty edges so stacked sheets cannot flicker native key registration.
// 'default-pop' goes under the claims its own screen already holds, so a late-mounted one cannot pop past a leave guard or an open sheet; it still sits above the screens beneath.
export type PageBackHold = Readonly<{
  scope: string | null
  placement: 'top' | 'default-pop'
}>

export type PageBackConsumers = {
  readonly claim: (consumer: PageBackConsumer, hold?: PageBackHold) => () => void
  readonly press: () => void
  // Same walk as press, without the shell's unclaimed handoff. A page control reports that itself.
  readonly dispatch: () => boolean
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

  // Snapshot, then walk newest first. Hermes has no toReversed, and disposing one consumer must not skip the one beneath it.
  function taken(): boolean {
    const stack = held.slice()
    for (let index = stack.length - 1; index >= 0; index--) {
      if (stack[index].consumer()) {
        return true
      }
    }
    return false
  }

  return {
    claim: (consumer, hold) => {
      const entry = { consumer, hold: hold ?? null }
      const before = held.length
      const guard =
        hold?.placement === 'default-pop'
          ? held.findIndex(
              (other) =>
                other.hold?.placement !== 'default-pop' &&
                (other.hold?.scope ?? null) === hold.scope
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
    press: () => {
      if (!taken()) {
        args.onUnclaimed()
      }
    },
    dispatch: () => taken(),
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
