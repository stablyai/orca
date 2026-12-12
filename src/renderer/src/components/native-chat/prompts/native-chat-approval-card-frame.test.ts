import { expect, it } from 'vitest'
import {
  APPROVAL_DOCK_DARK_FRAME,
  approvalCardFrameClasses
} from './native-chat-approval-card-frame'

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

it('frames the worker dock in dark only, from host-owned security tokens by name', () => {
  const classes = APPROVAL_DOCK_DARK_FRAME.split(' ')
  expect(classes.every((c) => c.startsWith('dark:'))).toBe(true)
  // The dock sits outside SecuritySurface, so themeable --card/--foreground would let a plugin restyle it.
  const vars = [...APPROVAL_DOCK_DARK_FRAME.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1])
  expect(vars.length).toBeGreaterThan(0)
  expect(vars.every((v) => v.startsWith('--orca-security-'))).toBe(true)
})
