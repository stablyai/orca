import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { RemoteRuntimeEgressIndicator } from './browser-egress-indicator'

const environmentId = 'relayed-wsl:win:wsl%3Aubuntu'

export const relayedWslHost = defineFixture({
  width: 340,
  setup: () =>
    setRelayedWslHosts([
      {
        environmentId,
        pairedEnvironmentId: 'win',
        pairedName: 'Desk PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready'
      }
    ]),
  interact: (frame) =>
    frame.querySelector<HTMLElement>('[data-testid="ssh-egress-indicator"]')?.click(),
  render: () => (
    <div className="h-40 p-3">
      <RemoteRuntimeEgressIndicator runtimeEnvironmentId={environmentId} presentation="streamed" />
    </div>
  )
})
