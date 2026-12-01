import { describe, expect, it } from 'vitest'
import {
  canInstallRemoteServerUpdate,
  resolveRemoteServerReleaseTarget,
  type RemoteServerUpdatePolicyContext
} from './remote-server-release-policy'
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
})
