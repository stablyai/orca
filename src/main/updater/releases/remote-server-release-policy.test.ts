import { describe, expect, it } from 'vitest'
import { hasInstallableArtifactForPlatform } from '../../../shared/updater/release-channel'
import {
  canInstallRemoteServerUpdate,
  resolveRemoteServerReleaseTarget,
  revalidateDownloadedRemoteServerUpdate,
  type RemoteServerUpdatePolicyContext
} from './remote-server-release-policy'
import { resolveElectronPinnedRemoteTarget } from './updater-pinned-remote-target'
import type { DatedReleaseTag } from './updater-release-delay'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0)

const READY = async () => ({ readiness: 'ready' as const, daemonProtocolVersion: null })

function tag(version: string, ageDays: number | null): DatedReleaseTag {
  return {
    tag: `v${version}`,
    version,
    releasedAt: ageDays === null ? null : NOW - ageDays * DAY_MS
  }
}

function policyContext(
  overrides: Partial<RemoteServerUpdatePolicyContext> = {}
): RemoteServerUpdatePolicyContext {
  return {
    teamPolicy: undefined,
    emergencyFloor: null,
    memberChannel: null,
    getUpdateDelayDays: () => 0,
    ...overrides
  }
}

describe('resolveRemoteServerReleaseTarget', () => {
  it('holds newer releases inside updateDelayDays and selects an aged-out release when available', async () => {
    const feed = [tag('2.1.0', 2), tag('2.0.0', 10), tag('1.9.0', 20)]
    const team = { orgIds: ['org_a'], updateDelayDays: 7 }

    const heldOnly = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      { ignoreUpdateDelay: true },
      policyContext({ teamPolicy: team }),
      {
        now: NOW,
        fetchFeedTags: async () => feed,
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    )
    expect(heldOnly.kind).toBe('not-available')
    if (heldOnly.kind === 'not-available') {
      expect(heldOnly.delayedUpdate?.version).toBe('2.1.0')
      expect(heldOnly.delayedUpdate?.delayDays).toBe(7)
    }

    const agedOut = await resolveRemoteServerReleaseTarget(
      { currentVersion: '1.9.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      undefined,
      policyContext({ teamPolicy: team }),
      {
        now: NOW,
        fetchFeedTags: async () => feed,
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    )
    expect(agedOut.kind).toBe('target')
    if (agedOut.kind === 'target') {
      expect(agedOut.targetTag).toBe('v2.0.0')
      expect(agedOut.delayedUpdate?.version).toBe('2.1.0')
    }
  })

  it('evaluates minimumVersion and emergency floor against the server current version', async () => {
    const feed = [tag('2.2.0', 1), tag('2.1.0', 2), tag('2.0.0', 15)]
    const team = { orgIds: ['org_a'], updateDelayDays: 7, minimumVersion: '2.1.0' }

    // Server at 1.9.0 is below minimumVersion 2.1.0: skips 2.0.0 and bypasses delay to reach 2.1.0.
    const belowMin = await resolveRemoteServerReleaseTarget(
      { currentVersion: '1.9.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      undefined,
      policyContext({ teamPolicy: team }),
      {
        now: NOW,
        fetchFeedTags: async () => feed,
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    )
    expect(belowMin.kind).toBe('target')
    if (belowMin.kind === 'target') {
      expect(belowMin.targetTag).toBe('v2.1.0')
      expect(belowMin.policy.minimumVersion).toBe('2.1.0')
    }

    // Server already at 2.1.0 satisfies minimumVersion, so delay holds 2.2.0.
    const atMin = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.1.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      undefined,
      policyContext({ teamPolicy: team }),
      {
        now: NOW,
        fetchFeedTags: async () => feed,
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    )
    expect(atMin.kind).toBe('not-available')
    if (atMin.kind === 'not-available') {
      expect(atMin.delayedUpdate?.version).toBe('2.2.0')
      expect(atMin.policy.minimumVersion).toBeUndefined()
    }

    // Emergency floor activates for a server below 2.0.5 even when team delay is 30 days.
    const emergency = await resolveRemoteServerReleaseTarget(
      { currentVersion: '1.9.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      undefined,
      policyContext({
        teamPolicy: { orgIds: ['org_a'], updateDelayDays: 30, updateChannel: 'rc' },
        emergencyFloor: '2.1.0'
      }),
      {
        now: NOW,
        fetchFeedTags: async () => [tag('2.2.0-rc.1', 0), ...feed],
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    )
    expect(emergency.kind).toBe('target')
    if (emergency.kind === 'target') {
      expect(emergency.targetTag).toBe('v2.2.0')
      expect(emergency.policy.team?.emergency).toBe(true)
      expect(emergency.policy.delayDays).toBe(0)
      expect(emergency.policy.includePrerelease).toBe(false)
    }
  })

  it('enforces team and member release channels and refuses perf checks under team policy', async () => {
    const feed = [tag('2.1.0-rc.1', 10), tag('2.0.5', 10), tag('2.0.0', 20)]

    const stableTeam = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      { includePrerelease: true },
      policyContext({ teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable' } }),
      { now: NOW, fetchFeedTags: async () => feed, probeTagReadiness: READY }
    )
    expect(stableTeam.kind).toBe('target')
    if (stableTeam.kind === 'target') {
      expect(stableTeam.targetTag).toBe('v2.0.5')
      expect(stableTeam.policy.includePrerelease).toBe(false)
    }

    const rcTeam = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      { includePrerelease: false },
      policyContext({ teamPolicy: { orgIds: ['org_a'], updateChannel: 'rc' } }),
      { now: NOW, fetchFeedTags: async () => feed, probeTagReadiness: READY }
    )
    expect(rcTeam.kind).toBe('target')
    if (rcTeam.kind === 'target') {
      expect(rcTeam.targetTag).toBe('v2.1.0-rc.1')
      expect(rcTeam.policy.includePrerelease).toBe(true)
    }

    const perfRefused = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      { includePerfPrerelease: true },
      policyContext({ teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable' } }),
      { now: NOW, fetchFeedTags: async () => feed, probeTagReadiness: READY }
    )
    expect(perfRefused).toMatchObject({ kind: 'refused', code: 'teamUpdatePolicy' })
  })

  it('treats unpublished server artifacts as not-available and falls back to ready last-good tag', async () => {
    const feed = [tag('2.1.0', 10), tag('2.0.5', 12), tag('2.0.0', 20)]
    const result = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      undefined,
      policyContext(),
      {
        now: NOW,
        fetchFeedTags: async () => feed,
        probeTagReadiness: async (candidateTag) => ({
          readiness: candidateTag === 'v2.1.0' ? 'not-ready' : 'ready',
          daemonProtocolVersion: null
        })
      }
    )
    expect(result.kind).toBe('target')
    if (result.kind === 'target') {
      expect(result.targetTag).toBe('v2.0.5')
    }
  })
})

describe('canInstallRemoteServerUpdate', () => {
  it('refuses install when team policy changes after download or when server downloaded an unapproved version', async () => {
    const feed = [tag('2.1.0-rc.1', 10), tag('2.0.5', 10)]
    const initialContext = policyContext({
      teamPolicy: { orgIds: ['org_a'], updateChannel: 'rc', updateDelayDays: 7 }
    })
    const resolution = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      undefined,
      initialContext,
      {
        now: NOW,
        fetchFeedTags: async () => feed,
        fetchOlderTags: async () => [],
        probeTagReadiness: READY
      }
    )
    expect(resolution.kind).toBe('target')
    if (resolution.kind !== 'target') {
      return
    }
    const approval = {
      serverCurrentVersion: '2.0.0',
      policy: resolution.policy,
      tags: resolution.approvedTags
    }

    expect(canInstallRemoteServerUpdate('2.0.0', '2.1.0-rc.1', initialContext, approval)).toEqual({
      allowed: true
    })

    // Policy switched to stable after download.
    expect(
      canInstallRemoteServerUpdate(
        '2.0.0',
        '2.1.0-rc.1',
        policyContext({
          teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable', updateDelayDays: 7 }
        }),
        approval
      )
    ).toEqual({ allowed: false, reason: 'policy-changed' })

    // Old server ignored targetTag and downloaded a version not in approvedTags.
    expect(canInstallRemoteServerUpdate('2.0.0', '2.2.0', initialContext, approval)).toEqual({
      allowed: false,
      reason: 'unapproved-version'
    })

    // Emergency floor arrived after download.
    expect(
      canInstallRemoteServerUpdate(
        '2.0.0',
        '2.1.0-rc.1',
        policyContext({ ...initialContext, emergencyFloor: '2.2.0' }),
        approval
      )
    ).toEqual({ allowed: false, reason: 'policy-changed' })
  })

  it('refuses unapproved installs under personal updateDelayDays and stays backward compatible when unmanaged', () => {
    const delayedContext = policyContext({ getUpdateDelayDays: () => 7 })
    expect(canInstallRemoteServerUpdate('2.0.0', '2.1.0', delayedContext, null)).toEqual({
      allowed: false,
      reason: 'unapproved-version'
    })

    // Unmanaged desktop with zero delay allows existing Electron host installs without prior approval.
    expect(canInstallRemoteServerUpdate('2.0.0', '2.1.0', policyContext(), null)).toEqual({
      allowed: true
    })
  })

  it('allows explicit prerelease, perf, and ignoreUpdateDelay checks that selection approved', async () => {
    const feed = [tag('2.2.0-rc.1.perf', 1), tag('2.1.0-rc.2', 2), tag('2.1.0', 2)]

    // Stable memberChannel + explicit RC check.
    const stableMember = policyContext({ memberChannel: 'stable' })
    const rcRes = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'darwin', installMode: 'interactive' },
      { includePrerelease: true },
      stableMember,
      { now: NOW, fetchFeedTags: async () => feed, probeTagReadiness: READY }
    )
    expect(rcRes.kind).toBe('target')
    if (rcRes.kind === 'target') {
      expect(
        canInstallRemoteServerUpdate('2.0.0', rcRes.targetVersion, stableMember, {
          serverCurrentVersion: '2.0.0',
          policy: rcRes.policy,
          tags: rcRes.approvedTags
        })
      ).toEqual({ allowed: true })
    }

    // Personal delay + explicit perf check.
    const delayedMember = policyContext({ getUpdateDelayDays: () => 7 })
    const perfRes = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'darwin', installMode: 'interactive' },
      { includePerfPrerelease: true },
      delayedMember,
      { now: NOW, fetchFeedTags: async () => feed, probeTagReadiness: READY }
    )
    expect(perfRes.kind).toBe('target')
    if (perfRes.kind === 'target') {
      expect(
        canInstallRemoteServerUpdate('2.0.0', perfRes.targetVersion, delayedMember, {
          serverCurrentVersion: '2.0.0',
          policy: perfRes.policy,
          tags: perfRes.approvedTags
        })
      ).toEqual({ allowed: true })
      // Raising member delay after download still invalidates the approval.
      expect(
        canInstallRemoteServerUpdate(
          '2.0.0',
          perfRes.targetVersion,
          policyContext({ getUpdateDelayDays: () => 14 }),
          {
            serverCurrentVersion: '2.0.0',
            policy: perfRes.policy,
            tags: perfRes.approvedTags
          }
        )
      ).toEqual({ allowed: false, reason: 'policy-changed' })
    }

    // Team manages only updateChannel + personal delay bypassed with ignoreUpdateDelay: true.
    const teamChannelOnly = policyContext({
      teamPolicy: { orgIds: ['org_a'], updateChannel: 'stable' },
      getUpdateDelayDays: () => 7
    })
    const ignoreRes = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      { ignoreUpdateDelay: true },
      teamChannelOnly,
      { now: NOW, fetchFeedTags: async () => feed, probeTagReadiness: READY }
    )
    expect(ignoreRes.kind).toBe('target')
    if (ignoreRes.kind === 'target') {
      expect(
        canInstallRemoteServerUpdate('2.0.0', ignoreRes.targetVersion, teamChannelOnly, {
          serverCurrentVersion: '2.0.0',
          policy: ignoreRes.policy,
          tags: ignoreRes.approvedTags
        })
      ).toEqual({ allowed: true })
    }
  })
})

describe('resolveElectronPinnedRemoteTarget', () => {
  it('pins desktop-approved targetTag on Electron hosts while rejecting downgrades and host-disallowed tags', async () => {
    const pinned = await resolveElectronPinnedRemoteTarget({
      currentVersion: '2.0.0',
      targetTag: 'v2.1.0',
      team: undefined,
      includePrerelease: false,
      delayDays: 0,
      probeManifest: READY
    })
    expect(pinned).toEqual({
      state: 'ready',
      tag: 'v2.1.0',
      url: 'https://github.com/stablyai/orca/releases/download/v2.1.0',
      allowPrerelease: false
    })

    // Rejects downgrades and dev channels.
    await expect(
      resolveElectronPinnedRemoteTarget({
        currentVersion: '2.1.0',
        targetTag: 'v2.0.0',
        team: undefined,
        includePrerelease: false,
        delayDays: 0,
        probeManifest: READY
      })
    ).resolves.toEqual({ state: 'not-available' })
    await expect(
      resolveElectronPinnedRemoteTarget({
        currentVersion: '2.0.0',
        targetTag: 'v2.1.0-hourly.202611301200',
        team: undefined,
        includePrerelease: true,
        delayDays: 0,
        probeManifest: READY
      })
    ).resolves.toEqual({ state: 'not-available' })

    // Team-managed Electron host enforces its own channel on the pinned tag.
    await expect(
      resolveElectronPinnedRemoteTarget({
        currentVersion: '2.0.0',
        targetTag: 'v2.1.0-rc.1',
        team: { orgIds: ['org_a'], updateChannel: 'stable' },
        includePrerelease: false,
        delayDays: 0,
        probeManifest: READY
      })
    ).resolves.toEqual({ state: 'not-available' })

    // Remote win32 lookup without desktop arch checks standard latest.yml (not arm64-only).
    expect(hasInstallableArtifactForPlatform('win32', ['latest.yml'], undefined)).toBe(true)

    // Desktop delay 0 pins v2.2.0 (1 day old) while v2.1.0 (10 days old) is also eligible:
    // an unmanaged Electron host with personal delayDays: 7 follows the client-authorized targetTag
    // instead of rejecting it and hiding eligible updates.
    const desktopPinned = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'darwin', installMode: 'interactive' },
      undefined,
      {
        teamPolicy: undefined,
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      {
        now: NOW,
        fetchFeedTags: async () => [tag('2.2.0', 1), tag('2.1.0', 10)],
        probeTagReadiness: READY
      }
    )
    expect(desktopPinned).toMatchObject({ kind: 'target', targetTag: 'v2.2.0' })
    await expect(
      resolveElectronPinnedRemoteTarget({
        currentVersion: '2.0.0',
        targetTag: desktopPinned.kind === 'target' ? desktopPinned.targetTag : 'v2.2.0',
        team: undefined,
        includePrerelease: false,
        delayDays: 7,
        now: NOW,
        probeManifest: READY,
        fetchTeamCandidates: async () => {
          throw new Error('unmanaged host should not enforce personal delay over client targetTag')
        }
      })
    ).resolves.toEqual({
      state: 'ready',
      tag: 'v2.2.0',
      url: 'https://github.com/stablyai/orca/releases/download/v2.2.0',
      allowPrerelease: false
    })

    // Team-managed Electron host with updateDelayDays: 7 still enforces team release age.
    await expect(
      resolveElectronPinnedRemoteTarget({
        currentVersion: '2.0.0',
        targetTag: 'v2.2.0',
        team: { orgIds: ['org_a'], updateDelayDays: 7 },
        includePrerelease: false,
        delayDays: 7,
        now: NOW,
        probeManifest: READY,
        fetchTeamCandidates: async () => ({
          tags: ['v2.1.0'],
          state: 'ready',
          releaseDelay: {
            heldRelease: tag('2.2.0', 1),
            isTagOldEnough: (candidate) => candidate === 'v2.1.0'
          }
        })
      })
    ).resolves.toEqual({ state: 'not-available' })
    await expect(
      resolveElectronPinnedRemoteTarget({
        currentVersion: '2.0.0',
        targetTag: 'v2.1.0',
        team: { orgIds: ['org_a'], updateDelayDays: 7 },
        includePrerelease: false,
        delayDays: 7,
        now: NOW,
        probeManifest: READY,
        fetchTeamCandidates: async () => ({
          tags: ['v2.1.0'],
          state: 'ready',
          releaseDelay: {
            heldRelease: tag('2.2.0', 1),
            isTagOldEnough: (candidate) => candidate === 'v2.1.0'
          }
        })
      })
    ).resolves.toEqual({
      state: 'ready',
      tag: 'v2.1.0',
      url: 'https://github.com/stablyai/orca/releases/download/v2.1.0',
      allowPrerelease: false
    })

    // Team-managed Electron host passes requiredDelayVersion when checking team delay history.
    let seenRequiredDelayVersion: string | undefined
    await expect(
      resolveElectronPinnedRemoteTarget({
        currentVersion: '2.0.0',
        targetTag: 'v2.1.0',
        team: { orgIds: ['org_a'], updateDelayDays: 7 },
        includePrerelease: false,
        delayDays: 7,
        now: NOW,
        probeManifest: READY,
        fetchTeamCandidates: async (_v, _max, opts) => {
          seenRequiredDelayVersion = opts?.requiredDelayVersion
          return {
            tags: ['v2.2.0'],
            state: 'ready',
            releaseDelay: {
              heldRelease: null,
              isTagOldEnough: (candidate) => candidate === 'v2.1.0'
            }
          }
        }
      })
    ).resolves.toEqual({
      state: 'ready',
      tag: 'v2.1.0',
      url: 'https://github.com/stablyai/orca/releases/download/v2.1.0',
      allowPrerelease: false
    })
    expect(seenRequiredDelayVersion).toBe('2.1.0')

    // approvedTags never includes tags older than currentVersion (no downgrade leak).
    const rcResolution = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      { includePrerelease: true },
      {
        teamPolicy: { orgIds: ['org_a'], updateChannel: 'rc' },
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      },
      {
        now: NOW,
        fetchFeedTags: async () => [tag('2.1.0-rc.1', 10), tag('1.9.0', 20)],
        probeTagReadiness: READY
      }
    )
    expect(rcResolution).toMatchObject({
      kind: 'target',
      targetTag: 'v2.1.0-rc.1',
      approvedTags: ['v2.1.0-rc.1']
    })
  })

  it('blocks remote checks and downloaded install revalidation when team policy sets disableUpdates with zero delay unless an emergency floor applies', async () => {
    let feedCalls = 0
    const disabledContext = {
      teamPolicy: { orgIds: ['org_a'], disableUpdates: true },
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    }
    const checkResolution = await resolveRemoteServerReleaseTarget(
      { currentVersion: '2.0.0', hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      undefined,
      disabledContext,
      {
        now: NOW,
        fetchFeedTags: async () => {
          feedCalls += 1
          return [tag('2.1.0', 20)]
        },
        probeTagReadiness: READY
      }
    )
    expect(checkResolution).toMatchObject({ kind: 'refused', code: 'teamUpdatePolicy' })
    expect(feedCalls).toBe(0)

    await expect(
      revalidateDownloadedRemoteServerUpdate(
        {
          currentVersion: '2.0.0',
          hostPlatform: 'linux',
          installMode: 'supervised-headless-serve'
        },
        '2.1.0',
        disabledContext,
        { now: NOW }
      )
    ).resolves.toEqual({ allowed: false, reason: 'policy-changed' })

    await expect(
      revalidateDownloadedRemoteServerUpdate(
        {
          currentVersion: '2.0.0',
          hostPlatform: 'linux',
          installMode: 'supervised-headless-serve'
        },
        '2.1.0',
        { ...disabledContext, emergencyFloor: '2.1.0' },
        { now: NOW }
      )
    ).resolves.toEqual({ allowed: true })
  })
})
