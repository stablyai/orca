import { expect, it } from 'vitest'
import { hasTerminalDirectionPadSpace, type SideRailStrip } from './side-rail-strip'

const strip = (height: number): SideRailStrip => ({
  side: 'right',
  width: 84,
  top: 150,
  bottom: 0,
  height
})

// Back sits over the keys at the top of the strip, so with the keyboard up it can take the room a
// pinned pad leaves them; the pad then scrolls with the keys instead.
it('pins the direction pad only when the keys keep their room under what sits above them', () => {
  expect([
    hasTerminalDirectionPadSpace(strip(260)),
    hasTerminalDirectionPadSpace(strip(260), 56),
    hasTerminalDirectionPadSpace(strip(320), 56)
  ]).toEqual([true, false, true])
})
