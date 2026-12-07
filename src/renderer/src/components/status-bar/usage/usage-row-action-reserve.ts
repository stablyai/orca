export type UsageRowActionReserve = {
  /** Line-1 padding that keeps the row's text clear of its action strip. */
  padding: string
  /** On the line: lets the summary or status wrap below the one-line budget. */
  stackSummary: string
  /** On the summary or status: moves it under the name, on the text rail. */
  stackedSummary: string
}

/**
 * Line-1 room for the row's action strip (20px items, 4px apart, 8px before the summary), and the
 * panel width below which the summary or status moves under the name.
 *
 * - `budget`: the one-line minimum is icon 30 + name floor 56 + gap 10 + meter, gaps and value
 *   74 = 170px of a submenu row's (width - 54px) content box. With 0, 1 or 2 actions it stacks
 *   below 224, 252 or 276px.
 * - `wide`: the row also carries a fixed chip ("--" or Sign in, up to 108px) or an urgent scoped
 *   flag (40px floor). It stacks below 340px, where the reset caption also hides.
 *
 * Once stacked, the line under the strip reclaims the strip's padding, so the moved part keeps
 * the full width beside the text rail. The strip only sits on the first line.
 */
export function usageRowActionReserve(
  count: number,
  stackAt: 'budget' | 'wide' = 'budget'
): UsageRowActionReserve {
  // Why literal classes: Tailwind only generates class names it can read in source.
  if (stackAt === 'wide') {
    if (count >= 2) {
      return {
        padding: 'pr-[52px]',
        stackSummary: '@max-[340px]:flex-wrap @max-[340px]:gap-y-1',
        stackedSummary:
          '@max-[340px]:ml-0 @max-[340px]:-mr-[52px] @max-[340px]:grow @max-[340px]:basis-full @max-[340px]:pl-[30px]'
      }
    }
    if (count === 1) {
      return {
        padding: 'pr-7',
        stackSummary: '@max-[340px]:flex-wrap @max-[340px]:gap-y-1',
        stackedSummary:
          '@max-[340px]:ml-0 @max-[340px]:-mr-7 @max-[340px]:grow @max-[340px]:basis-full @max-[340px]:pl-[30px]'
      }
    }
    return {
      padding: '',
      stackSummary: '@max-[340px]:flex-wrap @max-[340px]:gap-y-1',
      stackedSummary: '@max-[340px]:ml-0 @max-[340px]:basis-full @max-[340px]:pl-[30px]'
    }
  }
  if (count >= 2) {
    return {
      padding: 'pr-[52px]',
      stackSummary: '@max-[276px]:flex-wrap @max-[276px]:gap-y-1',
      stackedSummary:
        '@max-[276px]:ml-0 @max-[276px]:-mr-[52px] @max-[276px]:grow @max-[276px]:basis-full @max-[276px]:pl-[30px]'
    }
  }
  if (count === 1) {
    return {
      padding: 'pr-7',
      stackSummary: '@max-[252px]:flex-wrap @max-[252px]:gap-y-1',
      stackedSummary:
        '@max-[252px]:ml-0 @max-[252px]:-mr-7 @max-[252px]:grow @max-[252px]:basis-full @max-[252px]:pl-[30px]'
    }
  }
  return {
    padding: '',
    stackSummary: '@max-[224px]:flex-wrap @max-[224px]:gap-y-1',
    stackedSummary: '@max-[224px]:ml-0 @max-[224px]:basis-full @max-[224px]:pl-[30px]'
  }
}
