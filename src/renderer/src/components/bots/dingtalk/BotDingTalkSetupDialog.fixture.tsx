import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { DINGTALK_CLIENT_AUTH_FAILED } from '../../../../../shared/connector-bot-dingtalk-contract'
import { DingTalkSetupShell } from './BotDingTalkSetupDialog'
import { DingTalkSetupStepView, type DingTalkSetupStep } from './BotDingTalkSetupSteps'

function Example({ step, error }: { step: DingTalkSetupStep; error?: string }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const noop = () => undefined
  return (
    <div ref={setContainer} className="relative h-[530px] translate-x-0 bg-background">
      {container ? (
        <PortalContainerContext.Provider value={container}>
          <DingTalkSetupShell open close={noop}>
            <DingTalkSetupStepView
              step={step}
              error={error}
              close={noop}
              showQr={noop}
              useManual={noop}
              finishQr={noop}
              connect={noop}
            />
          </DingTalkSetupShell>
        </PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

export const start = defineFixture({ width: 610, render: () => <Example step={{ kind: 'qr' }} /> })
export const scan = defineFixture({
  width: 610,
  render: () => (
    <Example
      step={{
        kind: 'qr',
        registration: {
          id: 'fixture',
          verificationUrl: 'https://example.invalid/dingtalk-demo',
          intervalMs: 3000,
          expiresAt: 1950000000000
        }
      }}
    />
  )
})
export const manual = defineFixture({
  width: 610,
  render: () => <Example step={{ kind: 'manual' }} />
})
export const scannedOwner = defineFixture({
  width: 610,
  render: () => (
    <Example
      step={{
        kind: 'pair',
        app: {
          botId: 'fixture',
          clientId: 'ding_demo',
          connection: 'connected',
          ownerStaffId: 'demo-staff',
          robotName: 'Demo Robot'
        }
      }}
    />
  )
})
export const pairing = defineFixture({
  width: 610,
  render: () => (
    <Example
      step={{
        kind: 'pair',
        app: {
          botId: 'fixture',
          clientId: 'ding_demo',
          connection: 'connected',
          pairingCode: '000000'
        }
      }}
    />
  )
})
export const authError = defineFixture({
  width: 610,
  render: () => <Example step={{ kind: 'manual' }} error={DINGTALK_CLIENT_AUTH_FAILED} />
})
