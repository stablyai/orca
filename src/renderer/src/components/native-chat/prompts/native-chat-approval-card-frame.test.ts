import { expect, it } from 'vitest'
import { approvalCardFrameClasses } from './native-chat-approval-card-frame'

const SURFACE = /^(?:dark:)?(?:bg|border)-/

it('paints quiet and full cards on one surface derived only from host-owned tokens', () => {
  const surface = (quiet: boolean): string[] =>
    approvalCardFrameClasses({ stacked: false, joined: false, quiet })
      .card.split(' ')
      .filter((c) => SURFACE.test(c))
  expect(surface(true)).toEqual(surface(false))
  // .plugin-security-chrome remaps these tokens; a literal color would let the card drift from them.
  expect(surface(true)).toEqual([
    'border-border',
    'bg-card',
    'dark:border-foreground/10',
    'dark:bg-[color-mix(in_srgb,var(--foreground)_4.5%,var(--card))]'
  ])
})
