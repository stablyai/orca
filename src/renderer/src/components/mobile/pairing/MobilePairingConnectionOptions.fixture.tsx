import { useState } from 'react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { MobilePairingConnectionMode } from '#shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import type { MobileRelayStatusDetail } from '#shared/remote-runtime/relay/mobile-relay-status'
import { MobilePairingConnectionOptions } from './MobilePairingConnectionOptions'

const authStatus = {
  activeProfileId: 'default',
  configured: true,
  state: 'connected',
  persistence: 'none'
} as const

function ConnectionOptions({
  relayMintFailure
}: {
  relayMintFailure: MobileRelayMintFailure | null
}): React.JSX.Element {
  const [value, setValue] = useState<MobilePairingConnectionMode>('automatic')
  return (
    <div className="px-4 pt-20 pb-4">
      <MobilePairingConnectionOptions
        value={value}
        onChange={setValue}
        relayMintFailure={relayMintFailure}
      />
    </div>
  )
}

function relayRow(
  detail: Omit<MobileRelayStatusDetail, 'status'>,
  relayMintFailure: MobileRelayMintFailure | null = null
) {
  return defineFixture({
    width: 560,
    store: { orcaProfileAuthStatus: authStatus },
    setup: () => {
      window.api.mobile.getRelayStatus = async () => ({ status: 'offline', ...detail })
      window.api.orcaProfiles.authStatus = async () => authStatus
    },
    render: () => <ConnectionOptions relayMintFailure={relayMintFailure} />,
    interact: async (frame) => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      // Keyboard focus opens the tooltip at once, without the hover delay.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      frame.querySelector<HTMLElement>('[role="radio"] [data-slot="tooltip-trigger"]')?.focus()
    }
  })
}

export const relayNetworkError = relayRow({ reason: 'network' })
export const relayReasonMissing = relayRow({})
export const relayReasonUnknown = relayRow({ reason: 'from_a_newer_peer' })
export const relayServerError = relayRow({ reason: 'director_assignment_503' })
export const relayMintFailed = relayRow(
  {},
  { code: 'relay_network', stage: 'create_pairing_relay', message: 'Relay invite request failed' }
)
