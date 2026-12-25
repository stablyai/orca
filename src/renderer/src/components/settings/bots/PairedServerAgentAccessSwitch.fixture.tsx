import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { PairedServerListItem } from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { PairedServerAgentAccessSection } from './PairedServerAgentAccessSwitch'

const ignore = (): void => {}

const server = (
  item: Partial<PairedServerListItem> & { serverName: string }
): PairedServerListItem => ({
  environmentId: item.serverName,
  serverKey: `key_${item.serverName}`,
  platform: 'linux',
  access: null,
  supported: true,
  ...item
})

export const thisComputer = defineFixture({
  width: 720,
  render: () => (
    <PairedServerAgentAccessSection
      servers={[
        server({ serverName: 'dev-linux', access: 'allowed' }),
        server({ serverName: 'team-build-box', access: 'dismissed' })
      ]}
      onChange={ignore}
    />
  )
})

// A server whose Orca can't send these: off can't turn on; a saved on can still be turned off.
export const unsupported = defineFixture({
  width: 720,
  render: () => (
    <PairedServerAgentAccessSection
      servers={[
        server({ serverName: 'old-box', supported: false }),
        server({ serverName: 'old-box-allowed', supported: false, access: 'allowed' }),
        server({ serverName: 'Jinwoo’s MacBook Pro', platform: 'darwin', access: 'allowed' })
      ]}
      onChange={ignore}
    />
  )
})
