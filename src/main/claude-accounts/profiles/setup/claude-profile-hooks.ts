import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import {
  ClaudeProfileSurfaceError,
  runClaudeProfileSurface,
  type ClaudeProfileReport
} from '../claude-profile-report'
import { syncClaudeProfileSettings } from './claude-profile-settings'
import { SETTINGS_FILES } from './claude-profile-sharing'

type InstallHooks = ((target: { configDir: string }) => Promise<AgentHookInstallStatus>) | null

/** A deferred-hook resume only runs on a profile that is still prepared. */
export async function assertClaudeProfileResumable(
  profile: ClaudeProfileDescriptor
): Promise<void> {
  const exists = (path: string): Promise<boolean> =>
    stat(path).then(
      () => true,
      () => false
    )
  if (!(await exists(claudeProfileMarkerPath(profile))) || !(await exists(profile.home))) {
    throw new ClaudeProfileSurfaceError('invalid-profile', 'Claude profile is no longer prepared')
  }
}

/** Runs after settings are synced so hook entries survive. */
export function installClaudeProfileHooks(
  report: ClaudeProfileReport,
  home: string,
  installHooks: InstallHooks,
  skipManagedHooks: boolean | undefined
): Promise<void> {
  return runClaudeProfileSurface(report, 'hooks', async () => {
    if (!installHooks || skipManagedHooks) {
      return 'absent'
    }
    const status = await installHooks({ configDir: home })
    if (status.state !== 'installed') {
      throw new Error(status.detail ?? `Claude hooks ${status.state}`)
    }
    return 'merged'
  })
}

/** Install hooks deferred at setup into an already prepared profile, touching only hooks and statusLine. */
export async function resumeClaudeProfileHooks(
  report: ClaudeProfileReport,
  source: string,
  home: string,
  installHooks: InstallHooks,
  skipManagedHooks: boolean | undefined
): Promise<void> {
  for (const name of SETTINGS_FILES) {
    await runClaudeProfileSurface(report, name, () =>
      syncClaudeProfileSettings(
        join(source, name),
        join(home, name),
        join(dirname(home), name.replace('.json', '-sync.json')),
        'resume'
      )
    )
  }
  await installClaudeProfileHooks(report, home, installHooks, skipManagedHooks)
}
