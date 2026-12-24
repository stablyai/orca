import { expect, it } from 'vitest'
import { parseCurrentDisplaySize } from './adb-devices'

it('reads the rotated size of the default display, not its natural or minimum size', () => {
  const displays = `
  Display: mDisplayId=2
    init=640x480 160dpi cur=640x480 app=640x480 rng=480x480-640x640
  Display: mDisplayId=0 (organized)
    init=1080x2424 420dpi base=900x2000 420dpi cur=2000x900 app=2000x900 rng=900x900-2000x2000`
  expect(parseCurrentDisplaySize(displays)).toEqual({ width: 2000, height: 900 })
  expect(parseCurrentDisplaySize("Can't find service: window")).toBeNull()
})
