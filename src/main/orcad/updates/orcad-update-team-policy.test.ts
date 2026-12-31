import { afterEach, describe, expect, it } from 'vitest'
import type { OrcaCloudTeamPolicy } from '#shared/orca-profiles/orca-cloud-team-policy'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { fetchNewestAgedOrcadRelease } from './orcad-release-age-policy'
import { checkOrcadPinnedVersion, type OrcadUpdatePolicyFetch } from './orcad-update-team-policy'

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

afterEach(() => {
  const profile = createDefaultLocalOrcaProfile(1)
  initializeActiveTeamProfile(ROOT, profile)(undefined)
  observeActiveTeamSession(ROOT, profile.id, undefined)
})

describe('fetchNewestAgedOrcadRelease', () => {
  it('continues past a page containing only filtered releases', async () => {
    const requests: string[] = []
    const fetchFn: OrcadUpdatePolicyFetch = async (input) => {
      requests.push(input)
      const releases =
        requests.length === 1
          ? Array.from({ length: 50 }, (_, index) => ({
              tag_name: `v1.4.${index}-rc.1`,
              published_at: '2020-01-01T00:00:00.000Z'
            }))
          : [{ tag_name: 'v1.4.300', published_at: '2020-01-01T00:00:00.000Z' }]
      return new Response(JSON.stringify(releases))
    }

    await expect(fetchNewestAgedOrcadRelease(DAY_MS, fetchFn)).resolves.toBe('1.4.300')
    expect(requests).toHaveLength(2)
    expect(requests[1]).toContain('&page=2')
  })

  it('stops on an empty raw page and reports non-OK responses as unknown', async () => {
    let requests = 0
    const emptyFetch: OrcadUpdatePolicyFetch = async () => {
      requests += 1
      return new Response('[]')
    }
    await expect(fetchNewestAgedOrcadRelease(DAY_MS, emptyFetch)).resolves.toBeNull()
    expect(requests).toBe(1)
    await expect(
      fetchNewestAgedOrcadRelease(DAY_MS, async () => new Response(null, { status: 404 }))
    ).resolves.toBeUndefined()
  })
})

describe('checkOrcadPinnedVersion', () => {
  it('blocks when disableUpdates is enabled', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], disableUpdates: true })

    await expect(checkOrcadPinnedVersion('1.4.300', 'v1.4.301')).resolves.toBe('blocked')
  })

  it('blocks an rc tag under the stable channel', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], updateChannel: 'stable' })

    await expect(checkOrcadPinnedVersion('1.4.300', 'v1.4.301-rc.1')).resolves.toBe('blocked')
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
})
