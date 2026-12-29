// Sharing on for each test in the calling file, as Orca Cloud says it for an account that has it.
import { afterEach, beforeEach } from 'vitest'

const SWITCH = 'ORCA_TEST_TEAM_SHARING'

export function withTeamSharingOn(): void {
  let before: string | undefined
  beforeEach(() => {
    before = process.env[SWITCH]
    process.env[SWITCH] = '1'
  })
  afterEach(() => {
    if (before === undefined) {
      delete process.env[SWITCH]
    } else {
      process.env[SWITCH] = before
    }
  })
}
