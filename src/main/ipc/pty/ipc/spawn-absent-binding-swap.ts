import type { ReplacedPaneOwner } from '../pane/replaced-pane-owner'

type AbsentBindingSwapState = {
  replacedPaneOwner?: ReplacedPaneOwner | null
  args: { connectionId?: string | null }
}

/** Keep dead bindings until one replacement write; the reservation excludes competing spawns. SSH owners still retire on their host. */
export function keepsAbsentBindingForSwap(ctx: AbsentBindingSwapState): boolean {
  return !ctx.replacedPaneOwner && !ctx.args.connectionId
}
