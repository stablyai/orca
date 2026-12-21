import { describe, expect, it, vi } from 'vitest'
import { createOrcaAdapter } from '../orca-adapter/adapter'
import { bootstrapOrgProfiles } from '../orca-adapter/profile-bootstrap'
import { OrcaAdapterError } from '../orca-adapter/types'
import {
  createSlackSocketModeIngress,
  SlackMemberMap,
  type SlackSocketEnvelope,
  type SlackWebSocketLike
} from './index'

async function makeTestAdapter() {
  const { registry } = await bootstrapOrgProfiles({
    getProfileCloudStatus: (profileId) => ({
      profileId,
      orcaCloudSignedIn: false,
      enabledConnectors: []
    })
  })
  const rpcCalls: { profileId: string; method: string; params: Record<string, unknown> }[] = []
  const adapter = createOrcaAdapter({
    registry,
    transport: {
      call: async <TResult = unknown>(req: {
        profileId: string
        method: string
        params: Record<string, unknown>
      }): Promise<TResult> => {
        rpcCalls.push(req)
        return { ok: true } as TResult
      }
    }
  })
  return { adapter, rpcCalls }
}

describe('Slack Socket Mode ingress (feature-flagged, mock-only)', () => {
  it('stays disabled when feature flag is off or tokens are missing', async () => {
    const { adapter } = await makeTestAdapter()
    const memberMap = new SlackMemberMap()

    const flagOff = createSlackSocketModeIngress({
      env: { SLACK_APP_TOKEN: 'xapp-test', SLACK_BOT_TOKEN: 'xoxb-test' },
      adapter,
      memberMap,
      recordSignedApproval: () => 'sig-1'
    })
    expect(flagOff.enabled).toBe(false)

    const noTokens = createSlackSocketModeIngress({
      env: { QUIBO_SLACK_SOCKET_MODE: '1' },
      adapter,
      memberMap,
      recordSignedApproval: () => 'sig-1'
    })
    expect(noTokens.enabled).toBe(false)
  })

  it('acknowledges envelopes, denies unmapped/non-owner Slack users, and allows signed owner gate approval', async () => {
    const { adapter, rpcCalls } = await makeTestAdapter()
    const memberMap = new SlackMemberMap([
      {
        teamId: 'T-LH',
        slackUserId: 'U-OMAR',
        orgId: 'learning-heroes',
        memberId: 'omar',
        role: 'owner'
      },
      {
        teamId: 'T-LH',
        slackUserId: 'U-TEAMMATE',
        orgId: 'learning-heroes',
        memberId: 'teammate',
        role: 'slack-member'
      }
    ])

    const sentFrames: string[] = []
    const socketBox: { current: SlackWebSocketLike | null } = { current: null }
    const received: SlackSocketEnvelope[] = []

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/apps.connections.open')) {
        return {
          ok: true,
          json: async () => ({ ok: true, url: 'wss://wss-primary.slack.com/mock' })
        } as unknown as Response
      }
      return {
        ok: true,
        json: async () => ({ ok: true, ts: '1700.1' })
      } as unknown as Response
    })

    const ingress = createSlackSocketModeIngress({
      env: {
        QUIBO_SLACK_SOCKET_MODE: '1',
        SLACK_APP_TOKEN: 'xapp-mock-token',
        SLACK_BOT_TOKEN: 'xoxb-mock-token'
      },
      adapter,
      memberMap,
      recordSignedApproval: ({ gateId }) => `signed-${gateId}`,
      fetchImpl: fetchMock as unknown as typeof fetch,
      createWebSocket: () => {
        socketBox.current = {
          readyState: 1,
          send: (data: string) => sentFrames.push(data),
          close: () => undefined,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null
        }
        return socketBox.current
      },
      onEnvelope: (env) => {
        received.push(env)
      }
    })

    expect(ingress.enabled).toBe(true)
    if (!ingress.enabled) {
      return
    }

    await ingress.client.connect()
    socketBox.current?.onmessage?.({
      data: JSON.stringify({ envelope_id: 'env-123', type: 'events_api', payload: {} })
    })
    expect(sentFrames).toContain(JSON.stringify({ envelope_id: 'env-123' }))
    expect(received).toHaveLength(1)

    const post = await ingress.mirror.postGate({
      orgId: 'learning-heroes',
      channelId: 'C-ALERTS',
      gateId: 'gate-1',
      kind: 'merge',
      ticketKey: 'ET-401',
      summary: 'Approve PR merge'
    })
    expect(post.ok).toBe(true)

    await expect(
      ingress.gateHandler.handle({
        teamId: 'T-LH',
        slackUserId: 'U-STRANGER',
        orgId: 'learning-heroes',
        gateId: 'gate-1',
        kind: 'merge',
        decision: 'approve'
      })
    ).rejects.toThrowError(OrcaAdapterError)

    await expect(
      ingress.gateHandler.handle({
        teamId: 'T-LH',
        slackUserId: 'U-TEAMMATE',
        orgId: 'learning-heroes',
        gateId: 'gate-1',
        kind: 'merge',
        decision: 'approve'
      })
    ).rejects.toThrowError(OrcaAdapterError)

    const approved = await ingress.gateHandler.handle({
      teamId: 'T-LH',
      slackUserId: 'U-OMAR',
      orgId: 'learning-heroes',
      gateId: 'gate-1',
      kind: 'merge',
      decision: 'approve'
    })
    expect(approved.signedApprovalId).toBe('signed-gate-1')
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]?.profileId).toBe('lh-prod')

    ingress.client.disconnect()
  })
})
