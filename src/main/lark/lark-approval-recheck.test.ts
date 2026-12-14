import { describe, expect, it, vi } from 'vitest'
import { recheckLarkApproval } from './lark-approval-recheck'
import type { LarkAccessProbeResult } from './lark-access-probe'
import type { LarkAppCredential } from './lark-credential-store'

const NOW = 1_700_000_000_000

function makeApp(overrides: Partial<LarkAppCredential> = {}): LarkAppCredential {
  return {
    appId: 'cli_a1b2c3d4e5f60001',
    appSecret: 'sec_test',
    region: 'feishu',
    botId: 'bot-scout',
    groupMode: 'mention_only',
    groupMsgStatus: 'not_requested',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function setup(probe: LarkAccessProbeResult) {
  const probeAccess = vi.fn().mockResolvedValue(probe)
  const updateAppMetadata = vi.fn().mockResolvedValue(null)
  return {
    probeAccess,
    updateAppMetadata,
    host: {
      getRestClient: () => ({ probeAccess }),
      updateAppMetadata
    },
    lastCheckedAt: new Map<string, number>()
  }
}

describe('recheckLarkApproval', () => {
  it('learns a missing bot open id from one probe and then stops probing', async () => {
    const { host, probeAccess, updateAppMetadata, lastCheckedAt } = setup({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    const app = makeApp()

    await recheckLarkApproval(host, app, { lastCheckedAt, now: NOW })
    expect(probeAccess).toHaveBeenCalledTimes(1)
    expect(updateAppMetadata).toHaveBeenCalledWith(
      app.appId,
      expect.objectContaining({ botOpenId: 'ou_bot_scout', groupMsgStatus: 'not_requested' }),
      expect.any(Function)
    )

    // A settled app that already knows its id is not probed at all.
    await recheckLarkApproval(host, makeApp({ botOpenId: 'ou_bot_scout' }), {
      lastCheckedAt: new Map(),
      now: NOW
    })
    await recheckLarkApproval(host, makeApp(), { lastCheckedAt, now: NOW + 1_000 })
    expect(probeAccess).toHaveBeenCalledTimes(1)
  })

  it('keeps the cached state when the probe cannot prove an identity or a change', async () => {
    const { host, updateAppMetadata, lastCheckedAt } = setup({
      status: 'connected',
      groupMsgStatus: 'not_requested'
    })
    await recheckLarkApproval(host, makeApp(), { lastCheckedAt, now: NOW })
    expect(updateAppMetadata).not.toHaveBeenCalled()
  })
})
