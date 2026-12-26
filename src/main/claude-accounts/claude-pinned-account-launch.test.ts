import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { prepareClaudePinnedAccountLaunch } from './claude-pinned-account-launch'
import { claudeProfileMarkerPath, describeClaudeProfile } from './profiles/claude-profile-paths'
import { prepareClaudeProfileForLaunch } from './profiles/routing/claude-profile-launch-preparation'

let dataRoot = ''

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true })
})

function launchWithAddressCheck(status: string) {
  dataRoot = mkdtempSync(join(tmpdir(), 'pinned-launch-'))
  const profile = describeClaudeProfile(dataRoot, 'acct-b', {
    executionHostId: 'local',
    runtime: 'host'
  })
  mkdirSync(profile.home, { recursive: true })
  writeFileSync(claudeProfileMarkerPath(profile), '{}')
  const router = {
    accountLogin: () => ({
      email: 'b@example.com',
      organizationUuid: null,
      organizationName: null
    }),
    envReady: Promise.resolve(),
    coveredBySystemDefault: () => false,
    prepareManagedLaunch: (target: typeof profile) =>
      prepareClaudeProfileForLaunch(
        target,
        Promise.resolve({ outcome: 'prepared', surfaces: {}, warnings: [] }),
        Promise.resolve(status)
      ),
    systemDefaultHome: () => dataRoot
  }
  return {
    home: profile.home,
    launch: prepareClaudePinnedAccountLaunch(router, dataRoot, 'acct-b')
  }
}

it("runs a pinned account from that account's own folder", async () => {
  const { home, launch } = launchWithAddressCheck('done')
  expect((await launch).envPatch.CLAUDE_CONFIG_DIR).toBe(home)
})

it('refuses a pinned account whose copied API address could not be set aside', async () => {
  await expect(launchWithAddressCheck('failed').launch).rejects.toThrow()
})
