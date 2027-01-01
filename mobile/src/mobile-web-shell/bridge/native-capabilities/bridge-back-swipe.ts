import * as z from 'zod'

// Optional page grant: the iOS view streams its edge swipe and the page goes Back itself, instead of one `back`.
export const BRIDGE_BACK_SWIPE_PROGRESS_GRANT = 'backSwipeProgress'

// Shell to page, posted by the native view itself: one step of the swipe, in px from where it began.
export const BRIDGE_BACK_SWIPE_FRAME = 'backSwipe'

export const BRIDGE_BACK_SWIPE_FRAME_FIELDS = {
  type: z.literal(BRIDGE_BACK_SWIPE_FRAME),
  phase: z.enum(['move', 'end']),
  dx: z.number().finite(),
  // On `end`: the finger's speed in px/s, and whether the swipe went far or fast enough to go Back.
  vx: z.number().finite().optional(),
  commit: z.boolean().optional()
}

export type BridgeBackSwipe =
  | { readonly phase: 'move'; readonly dx: number }
  | { readonly phase: 'end'; readonly dx: number; readonly vx: number; readonly commit: boolean }
