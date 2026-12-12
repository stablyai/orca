import { describe, expect, it, vi } from 'vitest'
import type { DriveLetterKind } from './drive-letter-kinds'
import {
  driveLetterToLookUp,
  freshDriveLocality,
  knownDriveLocality,
  type DriveLookupDeps
} from './wsl-drive-project-drive-locality'

function deps(kinds: DriveLetterKind[], classified: boolean): DriveLookupDeps {
  let clock = 100
  return {
    classify: vi.fn(async () => {
      clock = 200
      return kinds
    }),
    classifiedAt: () => (classified ? clock : 50),
    now: () => clock
  }
}
const decided = (locality: string) => locality

describe('fresh drive locality for a new project', () => {
  it('only C: is known without a lookup', () => {
    expect(knownDriveLocality('C:\\code\\app')).toBe('windows')
    expect(knownDriveLocality('W:\\home\\qa\\mapapp')).toBe('unknown')
    expect(driveLetterToLookUp('w:\\home\\qa\\mapapp')).toBe('W')
    expect(driveLetterToLookUp('C:\\code\\app')).toBeNull()
  })

  it('a letter just mapped into a distro is WSL; a local disk or other share is Windows', async () => {
    const wsl = deps([{ letter: 'W', share: '\\\\wsl.localhost\\orca-qa-g16' }], true)
    await expect(freshDriveLocality('W', wsl)).resolves.toBe(decided('wsl'))
    expect(wsl.classify).toHaveBeenCalledWith(['W'], 100)
    await expect(freshDriveLocality('D', deps([{ letter: 'D', share: null }], true))).resolves.toBe(
      decided('windows')
    )
    await expect(
      freshDriveLocality('S', deps([{ letter: 'S', share: '\\\\files\\team' }], true))
    ).resolves.toBe(decided('windows'))
  })

  it('cannot decide when the letter is unnamed or the lookup fails', async () => {
    await expect(freshDriveLocality('W', deps([], true))).resolves.toBe('unknown')
    const failing: DriveLookupDeps = {
      classify: async () => {
        throw new Error('powershell unavailable')
      },
      classifiedAt: () => undefined,
      now: () => 0
    }
    await expect(freshDriveLocality('W', failing)).resolves.toBe('unknown')
  })

  it('backing off, an older answer does not stand, even one naming a local disk', async () => {
    // It may predate `net use W: \\wsl.localhost\…`; pinning on it re-creates the cold-cache bug.
    const stale = deps([{ letter: 'W', share: null }], false)
    await expect(freshDriveLocality('W', stale)).resolves.toBe('unknown')
  })

  it('asks for an answer settled after the lookup began', async () => {
    const asked = deps([{ letter: 'D', share: null }], true)
    await freshDriveLocality('D', asked)
    expect(asked.classify).toHaveBeenCalledWith(['D'], 100)
  })
})
