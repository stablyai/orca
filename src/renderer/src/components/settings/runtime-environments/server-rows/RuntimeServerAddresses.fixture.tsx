import { PAIRED_ADDRESS_ID } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environment-addresses'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { RuntimeServerAddresses } from './runtime-server-addresses'

const server = {
  environmentId: 'build-box',
  addresses: [
    { id: 'lan', host: '192.168.1.20:6768' },
    { id: PAIRED_ADDRESS_ID, host: 'orca.example.com' }
  ],
  pinnedId: null,
  activeId: 'lan'
}

const frame = (content: React.ReactNode): React.JSX.Element => (
  <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5 text-xs">{content}</div>
)

export const automatic = defineFixture({
  width: 560,
  render: () => frame(<RuntimeServerAddresses server={server} />)
})

export const pinned = defineFixture({
  width: 560,
  render: () =>
    frame(
      <RuntimeServerAddresses
        server={{ ...server, pinnedId: PAIRED_ADDRESS_ID, activeId: PAIRED_ADDRESS_ID }}
      />
    )
})

export const oneAddress = defineFixture({
  width: 560,
  render: () =>
    frame(
      <RuntimeServerAddresses
        server={{
          ...server,
          addresses: server.addresses.slice(1),
          activeId: PAIRED_ADDRESS_ID
        }}
      />
    )
})
