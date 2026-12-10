import { expect, it } from 'vitest'
import { wslGuestShellPaths } from './wsl-guest-drive-path'

it("reads WSL's stand-in name characters in a drive path back as the Linux name", () => {
  // `C:\work\a\uF05Cb` is how Windows sees the drvfs file `a\b`, not the folder `a` holding `b`.
  expect(wslGuestShellPaths(['C:\\work\\a\uF05Cb'], 1).words[0]).toBe(
    `"\${orca_drive_c%/}"'/work/a\\b'`
  )
})
