import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { RuntimePairingGeneratorForm } from './RuntimePairingGeneratorForm'
import {
  runtimePairingReachForIntent,
  type RuntimePairingIntent
} from './runtime-pairing-link-state'

// "Share this computer" body width: sm:max-w-xl (576) minus p-6.
const DIALOG_WIDTH = 528
const LAN = { name: 'en0', address: '192.0.2.10' }

function generatedLinkFixture(intent: RuntimePairingIntent): ReturnType<typeof defineFixture> {
  const address = intent === 'local' ? '127.0.0.1' : LAN.address
  return defineFixture({
    width: DIALOG_WIDTH,
    store: { settings: { ...getDefaultSettings('/tmp'), machineName: 'work-laptop' } },
    render: () => (
      <div className="space-y-4">
        <RuntimePairingGeneratorForm
          intent={intent}
          loopbackAddress="127.0.0.1"
          networkInterfaces={[LAN]}
          disconnectedInterface={null}
          selectedAddress={address}
          refreshingNetworkInterfaces={false}
          isGeneratingPairing={false}
          webClientUrl={null}
          runtimePairingUrl="orca://pair?code=eyJ2IjoyLCJlbmRwb2ludCI6IndzOi8vMTkyLjAuMi4xMDo2NzY4In0"
          copiedTarget={null}
          generatedAddress={address}
          generatedReach={runtimePairingReachForIntent(intent)}
          grantRemoved={false}
          linkExpiry={{ kind: 'expires', at: Date.UTC(2026, 11, 4, 18, 30) }}
          onIntentChange={() => {}}
          onSelectedAddressChange={() => {}}
          onRefreshNetworkInterfaces={() => {}}
          onGenerate={() => {}}
          onCopy={() => {}}
        />
      </div>
    )
  })
}

export const anotherDeviceLink = generatedLinkFixture('another')
export const thisComputerLink = generatedLinkFixture('local')
