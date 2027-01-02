import { lstat } from 'node:fs/promises'
import { posix } from 'node:path'
import { WSL_CLAUDE_PROFILE_HELPER_FILENAME } from '#shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { runWslGuestNodeHelper } from '../../../wsl/execution/wsl-guest-node-helper'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { findClaudeAccount, getClaudeWslSelectionKey } from '../../selection/runtime-selection'
import type { ClaudeProfileRouterSettings } from '../routing/claude-profile-router'
import { claudeProfileMarkerPath } from '../claude-profile-paths'
import { COPY_CHECK_MARKERS, hasClaudeCredential } from '../setup/claude-profile-copied-address'
import { wslClaudeProfile } from './claude-profile-wsl-paths'

/** Throws when the next step would boot the distro. */
export type RequireRunning = () => Promise<void>

/** Past the lease: the user may just have stopped the distro, and a step would boot it. */
export function requireRunningNow(distro: string): RequireRunning {
  return () => assertWslUncPathRunning('', distro, { fresh: true })
}

// A few small file reads take milliseconds; a slower step before the next one makes it ask again.
const READ_BURST_MS = 1_000

/** Before each step of a usage read: one running list answers for a burst of them. */
export function requireRunningForReads(distro: string): RequireRunning {
  return () => assertWslUncPathRunning('', distro, { leaseMs: READ_BURST_MS })
}

export class WslAddressChecks {
  private readonly jobs = new Map<string, Promise<string>>()
  private readonly retrying = new Set<string>()
  private readonly started = new Set<string>()

  constructor(
    private readonly settings: () => ClaudeProfileRouterSettings,
    private readonly setups: ReadonlyMap<string, Promise<void>>
  ) {}

  async scan(distro: string, home: string, selected?: string, publish = false) {
    const key = getClaudeWslSelectionKey(distro)
    if (!publish && this.started.has(key)) {
      return
    }
    this.started.add(key)
    if (selected) {
      await this.check(distro, home, selected)
    }
    for (const account of this.settings().claudeManagedAccounts) {
      if (
        account.id !== selected &&
        account.managedAuthRuntime === 'wsl' &&
        getClaudeWslSelectionKey(account.wslDistro) === key
      ) {
        await this.check(distro, home, account.id)
      }
    }
  }

  async remove(id: string) {
    await this.jobs.get(id)
    this.jobs.delete(id)
    this.retrying.delete(id)
  }

  forLaunch(distro: string, home: string, id: string) {
    const job = this.check(distro, home, id)
    return this.retrying.has(id) ? null : job
  }

  check(distro: string, home: string, id: string) {
    const existing = this.jobs.get(id)
    if (existing) {
      return existing
    }
    const job = this.run(distro, home, id).catch(() => 'retry')
    this.jobs.set(id, job)
    void job.then((status) => {
      if (status === 'retry') {
        this.retrying.add(id)
      } else {
        this.retrying.delete(id)
      }
      if (status !== 'done') {
        this.jobs.delete(id)
      }
    })
    return job
  }

  private async run(distro: string, home: string, id: string) {
    const defaults = this.settings().agentDefaultEnv?.claude
    // The guest would change nothing; stay unchecked so removing the key prompts a check.
    if (hasClaudeCredential({ ...defaults, CLAUDE_CODE_OAUTH_TOKEN: undefined }, 'linux')) {
      return 'skipped'
    }
    await this.setups.get(id)?.catch(() => {})
    const requireRunning = requireRunningNow(distro)
    await requireRunning()
    const { profile } = wslClaudeProfile(home, distro, id)
    const markers = await Promise.all(
      COPY_CHECK_MARKERS.map((name) =>
        lstat(toWindowsWslPath(posix.join(posix.dirname(profile.home), name), distro)).catch(
          () => null
        )
      )
    )
    if (markers.every(Boolean)) {
      return 'done'
    }
    await lstat(toWindowsWslPath(claudeProfileMarkerPath(profile), distro))
    const settings = this.settings()
    const account = findClaudeAccount(settings, id)
    if (
      account?.managedAuthRuntime !== 'wsl' ||
      getClaudeWslSelectionKey(account.wslDistro) !== getClaudeWslSelectionKey(distro)
    ) {
      return 'retry'
    }
    return runWslGuestNodeHelper({
      distro,
      helperFilename: WSL_CLAUDE_PROFILE_HELPER_FILENAME,
      helperLabel: 'Claude account',
      helperArgs: [home, distro, 'check:address', id],
      input: JSON.stringify(settings.agentDefaultEnv?.claude ?? {}),
      requireRunning,
      timeoutMs: 15_000
    })
  }
}
