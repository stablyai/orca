import { describe, expect, it, vi } from 'vitest'
import type { DriveLetterKind } from './drive-letter-kinds'
import {
  driveLetterToLookUp,
  freshDriveLocality,
  knownDriveLocality,
  type DriveLookupDeps
} from './wsl-drive-project-drive-locality'

function deps(kinds: DriveLetterKind[], classified: boolean, backoffMs = 0): DriveLookupDeps {
  let clock = 100
  return {
    classify: vi.fn(async () => {
      clock = 200
      return kinds
    }),
    classifiedAt: () => (classified ? clock : 50),
    backoffRemainingMs: () => backoffMs,
    now: () => clock
  }
}
const decided = (locality: string) => ({ locality, retryInMs: null })

describe('fresh drive locality for a new project', () => {
  it('only C: is known without a lookup', () => {
    expect(knownDriveLocality('C:\\code\\app')).toBe('windows')
    expect(knownDriveLocality('W:\\home\\qa\\mapapp')).toBe('unknown')
    expect(driveLetterToLookUp('w:\\home\\qa\\mapapp')).toBe('W')
    expect(driveLetterToLookUp('C:\\code\\app')).toBeNull()
  })

  it('a letter just mapped into a distro is WSL; a local disk or other share is Windows', async () => {
    const wsl = deps([{ letter: 'W', share: '\\\\wsl.localhost\\orca-qa-g16' }], true)
    await expect(freshDriveLocality('W', wsl)).resolves.toEqual(decided('wsl'))
    expect(wsl.classify).toHaveBeenCalledWith(['W'])
    await expect(
      freshDriveLocality('D', deps([{ letter: 'D', share: null }], true))
    ).resolves.toEqual(decided('windows'))
    await expect(
      freshDriveLocality('S', deps([{ letter: 'S', share: '\\\\files\\team' }], true))
    ).resolves.toEqual(decided('windows'))
  })

  it('cannot decide when the letter is unnamed or the lookup fails', async () => {
    await expect(freshDriveLocality('W', deps([], true))).resolves.toEqual(decided('unknown'))
    const failing: DriveLookupDeps = {
      classify: async () => {
        throw new Error('powershell unavailable')
      },
      classifiedAt: () => undefined,
      backoffRemainingMs: () => 0,
      now: () => 0
    }
    await expect(freshDriveLocality('W', failing)).resolves.toEqual(decided('unknown'))
  })

  it('while backing off, a last-known answer stands; with none, it says when to ask again', async () => {
    const known = deps([{ letter: 'W', share: '\\\\wsl.localhost\\Ubuntu' }], false, 30_000)
    await expect(freshDriveLocality('W', known)).resolves.toEqual(decided('wsl'))
    await expect(freshDriveLocality('W', deps([], false, 30_000))).resolves.toEqual({
      locality: 'unknown',
      retryInMs: 30_000
    })
  })
})
