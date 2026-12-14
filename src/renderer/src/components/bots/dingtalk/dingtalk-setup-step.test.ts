import { describe, expect, it } from 'vitest'
import type { ConnectorDingTalkAppStatus } from '../../../../../shared/connector-bot-dingtalk-contract'
import { INITIAL_DINGTALK_SETUP_STEP, reduceDingTalkSetupStep } from './dingtalk-setup-step'

const app: ConnectorDingTalkAppStatus = {
  clientId: 'dingclient0001',
  botId: 'bot-1',
  streamState: 'connected'
}

describe('DingTalk setup steps', () => {
  it('never reports a robot connected until its owner is paired', () => {
    const linked = reduceDingTalkSetupStep(INITIAL_DINGTALK_SETUP_STEP, {
      type: 'linked',
      app,
      pairingCode: '123456'
    })
    expect(linked).toMatchObject({ kind: 'pair', pairingCode: '123456' })
    expect(
      reduceDingTalkSetupStep(linked, { type: 'paired', app: { ...app, ownerStaffId: 's1' } })
    ).toMatchObject({
      kind: 'connected'
    })
    // A burned code is not kept on screen once the host has none to offer this hour.
    const capped = reduceDingTalkSetupStep(linked, { type: 'pair_updated', app })
    expect(capped).toMatchObject({ kind: 'pair' })
    expect(capped.kind === 'pair' && capped.pairingCode).toBeFalsy()
    // Updating the secret of an already paired robot goes straight back to connected.
    expect(
      reduceDingTalkSetupStep(
        { kind: 'manual', error: null },
        { type: 'linked', app: { ...app, ownerStaffId: 's1' } }
      )
    ).toMatchObject({ kind: 'connected' })
  })
})
