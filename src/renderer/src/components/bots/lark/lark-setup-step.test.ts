import { describe, expect, it } from 'vitest'
import {
  INITIAL_LARK_SETUP_STEP,
  LARK_INTERNATIONAL_QR_ENABLED,
  formatLarkPairingCommand,
  larkAdminApprovalUrl,
  larkDeveloperConsoleUrl,
  larkManualPermissionsJson,
  larkRegionSupportsQr,
  reduceLarkSetupStep
} from './lark-setup-step'

const SAMPLE_APP = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu' as const,
  botId: 'bot-scout',
  botName: 'Scout',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya',
  ownerName: 'Maya Lin',
  wsState: 'connected' as const
}

describe('lark-setup-step', () => {
  it('transitions region -> qr -> domain switch -> pending-admin -> connected -> not_you', () => {
    let step = INITIAL_LARK_SETUP_STEP
    step = reduceLarkSetupStep(step, { type: 'pick_region', region: 'lark' })
    expect(step).toEqual({
      kind: 'region',
      region: 'lark',
      groupMode: 'mention_only',
      error: null
    })

    step = reduceLarkSetupStep(step, {
      type: 'qr_started',
      session: {
        sessionId: 'sess-1',
        verificationUriComplete:
          'https://accounts.larksuite.com/oauth/v1/app/registration?code=ABCD',
        intervalSec: 5,
        expiresAt: 1_700_000_600_000,
        region: 'lark'
      }
    })
    expect(step.kind).toBe('qr')

    step = reduceLarkSetupStep(step, { type: 'qr_domain_switched', region: 'feishu' })
    expect(step.kind === 'qr' && step.region).toBe('feishu')

    step = reduceLarkSetupStep(step, { type: 'pending_enable', app: SAMPLE_APP })
    expect(step.kind).toBe('pending-enable')

    step = reduceLarkSetupStep(step, { type: 'pending_admin', app: SAMPLE_APP })
    expect(step.kind).toBe('pending-admin')

    step = reduceLarkSetupStep(step, { type: 'connected', app: SAMPLE_APP })
    expect(step.kind).toBe('connected')

    step = reduceLarkSetupStep(step, { type: 'not_you' })
    expect(step).toEqual({
      kind: 'region',
      region: 'feishu',
      groupMode: 'mention_only',
      error: null
    })
  })

  it('keeps the mode the host registered when a pick lands while the request is in flight', () => {
    const session = {
      sessionId: 'sess-race',
      verificationUriComplete: 'https://accounts.feishu.cn/oauth/v1/app/registration?code=RACE',
      intervalSec: 5,
      expiresAt: 1_700_000_600_000,
      region: 'feishu' as const
    }
    let step = reduceLarkSetupStep(INITIAL_LARK_SETUP_STEP, {
      type: 'pick_group_mode',
      groupMode: 'all_group_messages'
    })
    // The request left with group read; the user moves the picker before it answers.
    step = reduceLarkSetupStep(step, { type: 'pick_group_mode', groupMode: 'mention_only' })
    step = reduceLarkSetupStep(step, {
      type: 'qr_started',
      session: { ...session, groupMode: 'all_group_messages' }
    })
    expect(step.kind === 'qr' && step.groupMode).toBe('all_group_messages')

    // An older host omits the registered mode; the dialog keeps the local pick as it always did.
    const legacy = reduceLarkSetupStep(
      reduceLarkSetupStep(INITIAL_LARK_SETUP_STEP, {
        type: 'pick_group_mode',
        groupMode: 'mention_only'
      }),
      { type: 'qr_started', session }
    )
    expect(legacy.kind === 'qr' && legacy.groupMode).toBe('mention_only')
  })

  it('keeps the picked group mode through QR and manual setup', () => {
    let step = reduceLarkSetupStep(INITIAL_LARK_SETUP_STEP, {
      type: 'pick_group_mode',
      groupMode: 'all_group_messages'
    })
    expect(step.kind === 'region' && step.groupMode).toBe('all_group_messages')

    step = reduceLarkSetupStep(step, {
      type: 'qr_started',
      session: {
        sessionId: 'sess-4',
        verificationUriComplete: 'https://accounts.feishu.cn/oauth/v1/app/registration?code=MODE',
        intervalSec: 5,
        expiresAt: 1_700_000_600_000,
        region: 'feishu'
      }
    })
    expect(step.kind === 'qr' && step.groupMode).toBe('all_group_messages')

    const manual = reduceLarkSetupStep(
      { kind: 'region', region: 'feishu', groupMode: 'mention_only', error: null },
      { type: 'open_manual' }
    )
    expect(manual.kind === 'manual' && manual.groupMode).toBe('mention_only')
    const finished = reduceLarkSetupStep(manual, {
      type: 'manual_connected',
      app: SAMPLE_APP,
      connectedAt: 1_700_000_000_000
    })
    expect(finished.kind === 'manual-finish' && finished.groupMode).toBe('mention_only')

    const back = reduceLarkSetupStep(finished, { type: 'open_region' })
    expect(back.kind === 'region' && back.groupMode).toBe('mention_only')
  })

  it('handles QR expiry', () => {
    let qr = reduceLarkSetupStep(INITIAL_LARK_SETUP_STEP, {
      type: 'qr_started',
      session: {
        sessionId: 'sess-2',
        verificationUriComplete: 'https://accounts.feishu.cn/oauth/v1/app/registration?code=XYZ',
        intervalSec: 5,
        expiresAt: 1_700_000_600_000,
        region: 'feishu'
      }
    })
    qr = reduceLarkSetupStep(qr, { type: 'qr_expired' })
    expect(qr.kind === 'qr' && qr.expired).toBe(true)
  })

  it('transitions manual -> manual-finish (with or without pairing) -> connected', () => {
    let step = reduceLarkSetupStep(INITIAL_LARK_SETUP_STEP, { type: 'open_manual' })
    step = reduceLarkSetupStep(step, {
      type: 'manual_connected',
      app: { ...SAMPLE_APP, region: 'lark', ownerOpenId: undefined },
      connectedAt: 1_700_000_000_000,
      pairingCode: '482913'
    })
    expect(step).toEqual({
      kind: 'manual-finish',
      region: 'lark',
      groupMode: 'mention_only',
      app: { ...SAMPLE_APP, region: 'lark', ownerOpenId: undefined },
      connectedAt: 1_700_000_000_000,
      pairingCode: '482913',
      error: null
    })

    step = reduceLarkSetupStep(step, {
      type: 'manual_pairing_code_updated',
      pairingCode: '918273'
    })
    expect(step.kind === 'manual-finish' && step.pairingCode).toBe('918273')

    const pairedApp = {
      ...SAMPLE_APP,
      region: 'lark' as const,
      ownerOpenId: 'ou_owner_maya',
      lastInboundMessageAt: 1_700_000_010_000
    }
    step = reduceLarkSetupStep(step, { type: 'connected', app: pairedApp })
    expect(step).toEqual({
      kind: 'connected',
      region: 'lark',
      app: pairedApp,
      error: null
    })

    const noPair = reduceLarkSetupStep(
      { kind: 'manual', region: 'lark', groupMode: 'mention_only', error: null },
      {
        type: 'manual_connected',
        app: { ...SAMPLE_APP, region: 'lark' },
        connectedAt: 1_700_000_000_500
      }
    )
    expect(noPair.kind === 'manual-finish' && noPair.pairingCode).toBeUndefined()
  })

  it('formats pairing commands, URLs, and permissions JSON cleanly', () => {
    expect(formatLarkPairingCommand('482913')).toBe('pair 482913')
    expect(larkDeveloperConsoleUrl('feishu')).toBe('https://open.feishu.cn/app')
    expect(larkAdminApprovalUrl('lark', 'cli_a1b2c3d4e5f60001')).toBe(
      'https://www.larksuite.com/admin/app/cli_a1b2c3d4e5f60001'
    )
    expect(larkManualPermissionsJson('all_group_messages')).toContain('"im:message.group_msg"')
    expect(larkManualPermissionsJson('mention_only')).not.toContain('"im:message.group_msg"')
    expect(larkRegionSupportsQr('feishu')).toBe(true)
    expect(larkRegionSupportsQr('lark')).toBe(LARK_INTERNATIONAL_QR_ENABLED)
  })

  it('keeps qr_failed error on qr step, supports error while connected, and resets on close', () => {
    let qr = reduceLarkSetupStep(INITIAL_LARK_SETUP_STEP, {
      type: 'qr_started',
      session: {
        sessionId: 'sess-3',
        verificationUriComplete: 'https://accounts.feishu.cn/oauth/v1/app/registration?code=DENY',
        intervalSec: 5,
        expiresAt: 1_700_000_600_000,
        region: 'feishu'
      }
    })
    qr = reduceLarkSetupStep(qr, { type: 'qr_failed', error: 'denied' })
    expect(qr.kind === 'qr' && qr.error).toBe('denied')

    let connected = reduceLarkSetupStep(qr, { type: 'connected', app: SAMPLE_APP })
    connected = reduceLarkSetupStep(connected, { type: 'error', error: 'disconnect_failed' })
    expect(connected.kind === 'connected' && connected.error).toBe('disconnect_failed')

    expect(reduceLarkSetupStep(connected, { type: 'reset' })).toEqual(INITIAL_LARK_SETUP_STEP)
  })
})
