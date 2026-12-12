import { afterEach, describe, expect, it } from 'vitest'
import type { OrcaCloudTeamPolicy } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { updaterFailureText } from '../../../shared/updater/updater-failure-copy'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  assertOrcadInstallAllowed,
  assertOrcadPinnedVersionAllowed,
  checkOrcadPinnedVersion,
  orcadPolicyErrorStatus,
  REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE,
  resolveOrcadPolicyCheckStatus,
  type OrcadUpdatePolicyFetch
} from './orcad-update-team-policy'

const ROOT = '/orca-orcad-update-policy-test'
const NOW_MS = Date.parse('2026-12-11T12:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000

function seedTeamPolicy(teamPolicy: OrcaCloudTeamPolicy | undefined): void {
  const cloud = {
    userId: 'user_1',
    cloudProfileId: 'cloud_1',
    email: 'member@example.test',
    linkedAt: 1,
    activeOrgId: 'org_1'
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  const finish = initializeActiveTeamProfile(ROOT, profile)
  finish({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: NOW_MS + DAY_MS,
    identity: cloud,
    capabilities: {
      flags: { team_settings: true },
      ...(teamPolicy ? { teamPolicy } : {}),
      refreshedAt: NOW_MS
    }
  })
}

function releaseAgeFetch(publishedAt: string | null): OrcadUpdatePolicyFetch {
  return async () =>
    publishedAt === null
      ? new Response('not found', { status: 404 })
      : new Response(JSON.stringify({ published_at: publishedAt, draft: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
}

function releaseListFetch(
  releases: readonly { tag: string; publishedAt: string }[]
): OrcadUpdatePolicyFetch {
  return async (url) => {
    if (url.includes('/releases?')) {
      return new Response(
        JSON.stringify(
          releases.map((entry) => ({
            tag_name: entry.tag,
            published_at: entry.publishedAt,
            draft: false
          }))
        ),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
    return new Response('not found', { status: 404 })
  }
}

afterEach(() => {
  const profile = createDefaultLocalOrcaProfile(1)
  initializeActiveTeamProfile(ROOT, profile)(undefined)
  observeActiveTeamSession(ROOT, profile.id, undefined)
})

describe('checkOrcadPinnedVersion', () => {
  it('allows any pin when the team does not manage updates', async () => {
    seedTeamPolicy({ orgIds: ['org_1'] })

    await expect(checkOrcadPinnedVersion('1.4.300', 'v1.4.301-rc.1')).resolves.toBe('allow')
  })

  it('blocks when disableUpdates is enabled', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], disableUpdates: true })

    await expect(checkOrcadPinnedVersion('1.4.300', 'v1.4.301')).resolves.toBe('blocked')
  })

  it('blocks an rc tag under the stable channel', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], updateChannel: 'stable' })

    await expect(checkOrcadPinnedVersion('1.4.300', 'v1.4.301-rc.1')).resolves.toBe('blocked')
  })

  it('bypasses delay for the lowest qualifying release at or above minimumVersion when none has aged out', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], minimumVersion: '1.4.300', updateDelayDays: 7 })
    const tenDaysAgo = new Date(NOW_MS - 10 * DAY_MS).toISOString()
    const oneDayAgo = new Date(NOW_MS - 1 * DAY_MS).toISOString()
    const oneHourAgo = new Date(NOW_MS - 60 * 60 * 1000).toISOString()
    const fetchNoExactMinimum = releaseListFetch([
      { tag: 'v1.4.299', publishedAt: tenDaysAgo },
      { tag: 'v1.4.301', publishedAt: oneDayAgo },
      { tag: 'v1.4.302', publishedAt: oneHourAgo }
    ])

    await expect(checkOrcadPinnedVersion('1.4.290', 'v1.4.299')).resolves.toBe('blocked')
    await expect(
      checkOrcadPinnedVersion('1.4.290', 'v1.4.301', {
        fetch: fetchNoExactMinimum,
        now: () => NOW_MS
      })
    ).resolves.toBe('allow')
    await expect(
      checkOrcadPinnedVersion('1.4.290', 'v1.4.302', {
        fetch: fetchNoExactMinimum,
        now: () => NOW_MS
      })
    ).resolves.toEqual({
      delayed: {
        version: '1.4.302',
        releasedAt: oneHourAgo,
        availableAt: new Date(Date.parse(oneHourAgo) + 7 * DAY_MS).toISOString(),
        delayDays: 7
      }
    })

    const fetchWithAgedMinimum = releaseListFetch([
      { tag: 'v1.4.300', publishedAt: tenDaysAgo },
      { tag: 'v1.4.301', publishedAt: oneDayAgo }
    ])
    await expect(
      checkOrcadPinnedVersion('1.4.290', 'v1.4.301', {
        fetch: fetchWithAgedMinimum,
        now: () => NOW_MS
      })
    ).resolves.toEqual({
      delayed: {
        version: '1.4.301',
        releasedAt: oneDayAgo,
        availableAt: new Date(Date.parse(oneDayAgo) + 7 * DAY_MS).toISOString(),
        delayDays: 7
      }
    })
  })

  it('delays a fresh tag inside the team delay window and allows it once past the delay', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], updateChannel: 'stable', updateDelayDays: 7 })
    const twoDaysAgo = new Date(NOW_MS - 2 * DAY_MS).toISOString()
    const eightDaysAgo = new Date(NOW_MS - 8 * DAY_MS).toISOString()

    await expect(
      checkOrcadPinnedVersion('1.4.300', 'v1.4.301', {
        fetch: releaseAgeFetch(twoDaysAgo),
        now: () => NOW_MS
      })
    ).resolves.toEqual({
      delayed: {
        version: '1.4.301',
        releasedAt: twoDaysAgo,
        availableAt: new Date(Date.parse(twoDaysAgo) + 7 * DAY_MS).toISOString(),
        delayDays: 7
      }
    })

    await expect(
      checkOrcadPinnedVersion('1.4.300', 'v1.4.301', {
        fetch: releaseAgeFetch(eightDaysAgo),
        now: () => NOW_MS
      })
    ).resolves.toBe('allow')

    await expect(
      checkOrcadPinnedVersion('1.4.300', 'v1.4.301', {
        fetch: releaseAgeFetch(null),
        now: () => NOW_MS
      })
    ).resolves.toBe('age-unknown')
  })

  it('reports unreadable release age at install as update server unreachable and retryable', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], updateChannel: 'stable', updateDelayDays: 7 })
    const unreachableMessage = updaterFailureText('updateServerUnreachable')

    await expect(
      assertOrcadInstallAllowed(
        '1.4.300',
        '1.4.301',
        releaseAgeFetch(null),
        new AbortController().signal
      )
    ).rejects.toThrow(unreachableMessage)

    expect(orcadPolicyErrorStatus(unreachableMessage)).toEqual({
      message: unreachableMessage,
      messageCode: 'updateServerUnreachable',
      retryable: true
    })
  })

  it('answers not-available for a pin that is not newer under a managing team policy', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], updateChannel: 'stable' })

    expect(() => assertOrcadPinnedVersionAllowed('1.4.300', 'v1.4.300')).not.toThrow()
    expect(() => assertOrcadPinnedVersionAllowed('1.4.300', 'v1.4.200')).not.toThrow()
    await expect(
      resolveOrcadPolicyCheckStatus('1.4.300', 'v1.4.300', undefined, new AbortController().signal)
    ).resolves.toEqual({ state: 'not-available', userInitiated: true })

    seedTeamPolicy({ orgIds: ['org_1'], disableUpdates: true })
    expect(() => assertOrcadPinnedVersionAllowed('1.4.300', 'v1.4.300')).toThrow(
      REMOTE_UPDATE_SERVER_POLICY_BLOCKED_CODE
    )
  })
})
