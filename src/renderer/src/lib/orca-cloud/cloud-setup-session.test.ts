import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const selectOrcaProfileOrg = vi.hoisted(() =>
  vi.fn(async (): Promise<{ status: string } | null> => ({ status: 'selected' }))
)
const storeState = vi.hoisted(() => ({
  orcaProfileAuthStatus: { cloud: { activeOrgId: undefined as string | undefined } },
  selectOrcaProfileOrg
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => storeState } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

import { toast } from 'sonner'
import type { CloudSetupSession } from '../../../../shared/orca-cloud-setup'
import {
  SETUP_FAST_POLL_MS,
  activeCloudSetupSessionId,
  getCloudSetupSnapshot,
  refreshCloudSetupSession,
  resetCloudSetupSessionsForTests,
  snapshotFromSession,
  startCloudSetupSession,
  subscribeCloudSetupSessions
} from './cloud-setup-session'

const ID = 'cs_AAAAAAAAAAAAAAAAAAAAAA'

function session(overrides: Partial<CloudSetupSession> = {}): CloudSetupSession {
  return {
    id: ID,
    steps: [
      { id: 'account', state: 'done' },
      { id: 'team', state: 'active' },
      { id: 'github', state: 'pending' }
    ],
    team: null,
    trial: null,
    plan: null,
    finished: false,
    error: null,
    expiresAt: Date.now() + 3600_000,
    ...overrides
  }
}

const cloudSetupStart = vi.fn()
const cloudSetupGet = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  cloudSetupStart.mockReset()
  cloudSetupGet.mockReset()
  selectOrcaProfileOrg.mockClear()
  storeState.orcaProfileAuthStatus.cloud.activeOrgId = undefined
  vi.stubGlobal(
    'window',
    Object.assign(globalThis, { api: { orcaProfiles: { cloudSetupStart, cloudSetupGet } } })
  )
})

afterEach(() => {
  resetCloudSetupSessionsForTests()
  vi.useRealTimers()
})

describe('cloud setup session (renderer)', () => {
  it('maps a session to panel rows with the team name as detail', () => {
    const snapshot = snapshotFromSession(
      session({
        steps: [
          { id: 'account', state: 'done' },
          { id: 'team', state: 'done' },
          { id: 'plan', state: 'done', detail: 'trial' }
        ],
        team: { orgId: 'org_1', name: 'acme', created: true },
        finished: true
      })
    )
    expect(snapshot.steps).toEqual([
      { id: 'account', state: 'done' },
      { id: 'team', state: 'done', detail: 'acme' },
      { id: 'plan', state: 'done', detail: 'trial' }
    ])
    expect(snapshot.finished).toBe(true)
    expect(snapshot.error).toBeUndefined()
  })

  it('starts, polls every 2 s, follows the new team, and stops when finished', async () => {
    cloudSetupStart.mockResolvedValue({ status: 'opened', sessionId: ID, expiresAt: 0 })
    cloudSetupGet.mockResolvedValueOnce({ status: 'ok', session: session() })
    const seen: string[] = []
    subscribeCloudSetupSessions((id) => seen.push(id))

    expect(
      await startCloudSetupSession({ repo: 'https://github.com/acme/web', needs: ['github'] })
    ).toEqual({
      sessionId: ID
    })
    expect(cloudSetupStart).toHaveBeenCalledWith({
      repo: 'https://github.com/acme/web',
      needs: ['github']
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(getCloudSetupSnapshot(ID)?.steps[1]).toEqual({ id: 'team', state: 'active' })
    expect(activeCloudSetupSessionId()).toBe(ID)

    cloudSetupGet.mockResolvedValueOnce({
      status: 'ok',
      session: session({
        steps: [
          { id: 'account', state: 'done' },
          { id: 'team', state: 'done' },
          { id: 'github', state: 'done' }
        ],
        team: { orgId: 'org_new', name: 'acme', created: true },
        finished: true
      })
    })
    await vi.advanceTimersByTimeAsync(SETUP_FAST_POLL_MS)
    expect(selectOrcaProfileOrg).toHaveBeenCalledWith('org_new')
    expect(getCloudSetupSnapshot(ID)?.finished).toBe(true)
    expect(seen).toEqual([ID, ID])
    expect(activeCloudSetupSessionId()).toBeNull()

    // Finished: no more polls.
    await vi.advanceTimersByTimeAsync(SETUP_FAST_POLL_MS * 3)
    expect(cloudSetupGet).toHaveBeenCalledTimes(2)
  })

  it('a failed switch to the setup team holds the team row and retries on the next poll', async () => {
    const finished = session({
      steps: [
        { id: 'account', state: 'done' },
        { id: 'team', state: 'done' },
        { id: 'github', state: 'done' }
      ],
      team: { orgId: 'org_new', name: 'acme', created: true },
      finished: true
    })
    cloudSetupGet.mockResolvedValue({ status: 'ok', session: finished })
    selectOrcaProfileOrg.mockResolvedValueOnce({ status: 'failed' })
    await refreshCloudSetupSession(ID)
    // Not "All set" under the old account: the team row still reads as checking.
    expect(getCloudSetupSnapshot(ID)?.steps[1]).toMatchObject({ id: 'team', state: 'loading' })

    await vi.advanceTimersByTimeAsync(SETUP_FAST_POLL_MS)
    expect(selectOrcaProfileOrg).toHaveBeenCalledTimes(2)
    expect(getCloudSetupSnapshot(ID)?.steps[1]).toMatchObject({ id: 'team', state: 'done' })
    // Switched: the finished session stops polling.
    await vi.advanceTimersByTimeAsync(SETUP_FAST_POLL_MS * 3)
    expect(cloudSetupGet).toHaveBeenCalledTimes(2)
  })

  it('stops on an expired session and returns null when setup cannot open', async () => {
    cloudSetupStart.mockResolvedValueOnce({ status: 'signed-out' })
    expect(await startCloudSetupSession({ needs: ['plan'] })).toBeNull()
    // A cancelled (or timed-out, or replaced) sign-in is not a failure: callers must not fall back
    // to another browser trip.
    cloudSetupStart.mockResolvedValueOnce({ status: 'cancelled' })
    expect(await startCloudSetupSession({ needs: ['plan'] })).toEqual({ cancelled: true })
    // A sign-in refused because bots hold the current account says why, and opens nothing else.
    cloudSetupStart.mockResolvedValueOnce({
      status: 'failed',
      error: "Remove these bots' connectors or move the bots first: Triage.",
      accountSwitchRefused: true
    })
    expect(await startCloudSetupSession({ needs: ['plan'] })).toEqual({ cancelled: true })
    expect(toast.error).toHaveBeenCalledWith('Still signed in to your current account', {
      description: "Remove these bots' connectors or move the bots first: Triage."
    })

    cloudSetupGet.mockResolvedValue({ status: 'not-found' })
    await refreshCloudSetupSession(ID)
    expect(getCloudSetupSnapshot(ID)).toBeNull()
    await vi.advanceTimersByTimeAsync(SETUP_FAST_POLL_MS * 2)
    expect(cloudSetupGet).toHaveBeenCalledTimes(1)
  })
})
