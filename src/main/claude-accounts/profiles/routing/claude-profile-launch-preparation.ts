import { existsSync } from 'node:fs'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'

/** First construction requires setup; a prepared profile keeps its existing bounded refresh behavior. */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setUp: (profile: ClaudeProfileDescriptor) => Promise<ClaudeProfileSetupReport>,
  /** Waited for with the refresh, within the same bound, so a stuck read cannot hold a launch. */
  syncSettings: (profile: ClaudeProfileDescriptor) => Promise<void>,
  waitMs = 5_000
): Promise<void> {
  if (!isDirectory(profile.home) || !existsSync(claudeProfileMarkerPath(profile))) {
    const report = await setUp(profile).catch(() => null)
    if (report?.outcome !== 'prepared') {
      throw claudeProfileSetupFailed()
    }
    return
  }
  const refresh = setUp(profile).catch((error: unknown) => {
    console.warn('[claude-profile] Account refresh failed:', error)
  })
  let timedOut = false
  await Promise.race([
    Promise.all([syncSettings(profile), refresh]),
    new Promise((resolve) => setTimeout(resolve, waitMs).unref()).then(() => {
      timedOut = true
    })
  ])
  if (timedOut) {
    console.warn('[claude-profile] Launching before the account refresh finished')
  }
}
