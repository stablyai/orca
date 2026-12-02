import { existsSync } from 'node:fs'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import { logSettingsResult } from './claude-profile-router-settings'
import type { ClaudeProfileAccountSetups } from './claude-profile-account-setups'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'

/**
 * First construction requires setup; a launch that joined it after its settings step also waits,
 * within the bound, for a read made after it asked. A prepared profile waits for its
 * own account's settings and the refresh within one bound; past it, the launch goes ahead with the
 * account's current copy while both finish in the background.
 */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setups: Pick<ClaudeProfileAccountSetups, 'start'>,
  waitMs = 5_000
): Promise<void> {
  const firstSetup = !isDirectory(profile.home) || !existsSync(claudeProfileMarkerPath(profile))
  const { done, settings } = setups.start(profile)
  if (firstSetup) {
    const report = await done.catch(() => null)
    if (report?.outcome !== 'prepared') {
      throw claudeProfileSetupFailed()
    }
  }
  const refresh = done.then(
    () => {},
    (error: unknown) => console.warn('[claude-profile] Account refresh failed:', error)
  )
  const deadline = Promise.withResolvers<'late'>()
  const timer = setTimeout(() => deadline.resolve('late'), waitMs)
  timer.unref?.()
  const outcome = await Promise.race([
    Promise.all([settings.then(logSettingsResult), refresh]),
    deadline.promise
  ])
  clearTimeout(timer)
  if (outcome === 'late') {
    console.warn('[claude-profile] Launching before the account refresh finished')
  }
}
