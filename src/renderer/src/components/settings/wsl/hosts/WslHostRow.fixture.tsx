import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { WslHostRow, type WslHostRowProps } from './WslHostRow'

const legacyRepo = (id: string) => ({
  id,
  path: `\\\\wsl.localhost\\Ubuntu\\home\\me\\${id}`,
  displayName: id,
  badgeColor: '',
  addedAt: 1
})

const props = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only id, name and the distro.
  environment: {
    id: 'wsl:ubuntu',
    name: 'Ubuntu',
    orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
  } as unknown as WslHostRowProps['environment'],
  status: { environmentId: 'wsl:ubuntu', distro: 'Ubuntu', state: 'ready', detail: null },
  unavailableLabel: null,
  acceptsNewWork: true,
  connectingId: null,
  confirmingForceId: null,
  setConfirmingForceId: () => {},
  connect: async () => {},
  onRestart: () => {},
  onRemove: () => {},
  connectOnLaunch: true,
  onConnectOnLaunchChange: () => {}
} satisfies WslHostRowProps

/** A host whose distro still has projects opened from Windows: the row offers Move in view. */
export const legacyProjects = defineFixture({
  width: 640,
  store: { repos: [legacyRepo('api'), legacyRepo('web')] },
  render: () => <WslHostRow {...props} />
})

/** A frozen server: its process runs, so liveness keeps the host ready while nothing answers. */
export const serverNotAnswering = defineFixture({
  width: 640,
  store: {
    runtimeStatusByEnvironmentId: new Map([
      [
        'wsl:ubuntu',
        {
          status: null,
          checkedAt: 1,
          snapshot: {
            environmentId: 'wsl:ubuntu',
            pairingRevision: 1,
            sequence: 1,
            checkedAt: 1,
            status: null,
            verification: 'unavailable',
            transport: 'disconnected',
            unanswered: true
          }
        }
      ]
    ])
  },
  render: () => <WslHostRow {...props} />
})

/** Orca can't tell whether an earlier server stopped (#80537): the row offers to set its files aside. */
export const leftoverServerFiles = defineFixture({
  width: 720,
  render: () => (
    <WslHostRow
      {...props}
      status={{
        ...props.status,
        state: 'failed',
        detail:
          'Orca’s server did not start because Orca could not prove that no earlier server still owns the server data folder (this server version, probe UNKNOWN) (launch check U:UNKNOWN). Nothing was started or changed.',
        leftoverServerFiles: true
      }}
    />
  )
})
