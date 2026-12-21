import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareClaudePinnedAccountLaunch } from './claude-pinned-account-launch'
import { claudeProfileMarkerPath, describeClaudeProfile } from './profiles/claude-profile-paths'

let dataRoot = ''

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true })
})

it('refreshes an already prepared pinned profile so current settings filtering applies', async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'pinned-launch-'))
  const profile = describeClaudeProfile(dataRoot, 'acct-b', {
    executionHostId: 'local',
    runtime: 'host'
  })
  mkdirSync(profile.home, { recursive: true })
  writeFileSync(claudeProfileMarkerPath(profile), '{}')
  const prepareAccount = vi.fn(async () => profile.home)
  const router = {
    accountLogin: () => ({
      email: 'b@example.com',
      organizationUuid: null,
      organizationName: null
    }),
    envReady: Promise.resolve(),
    coveredBySystemDefault: () => false,
    prepareAccount,
    systemDefaultHome: () => dataRoot
  }

  const launch = await prepareClaudePinnedAccountLaunch(router, dataRoot, 'acct-b')

  expect(prepareAccount).toHaveBeenCalledWith('acct-b')
  expect(launch.envPatch.CLAUDE_CONFIG_DIR).toBe(profile.home)
})
