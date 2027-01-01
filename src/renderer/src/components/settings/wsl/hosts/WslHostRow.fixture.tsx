import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { useWslMoveOrchestratorStatus } from '../../../wsl-move/move-status/wsl-move-orchestrator-status'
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

const waitingMove = (state: WslMoveOrchestratorRecord['state']) => {
  useWslMoveOrchestratorStatus.setState({
    records: {
      ubuntu: {
        distro: 'Ubuntu',
        state,
        attempts: 0,
        appVersion: '1.0.0',
        updatedAt: 0,
        userAsked: true
      }
    },
    choicesLoaded: true
  })
  return <WslHostRow {...props} status={undefined} connectOnLaunch={false} />
}

/** The user's own move waits: Connect on launch is off, so nothing connected its host yet. */
export const moveWaitingForHost = defineFixture({
  width: 640,
  render: () => waitingMove({ kind: 'pending' })
})

/** The same after Check again could not connect the host: the row says why. */
export const moveHostDidNotConnect = defineFixture({
  width: 640,
  render: () =>
    waitingMove({
      kind: 'backoff',
      nextAttemptAt: 1,
      reason: 'wsl_move_host_unavailable',
      error: 'The WSL server did not start within 30 seconds.'
    })
})

/** Orca gave its own move up; the row names what was open at the last try. */
export const moveGivenUpWithOpenTerminals = defineFixture({
  width: 640,
  render: () =>
    waitingMove({
      kind: 'parked',
      reason: 'attempts-exhausted',
      openTerminals: [`/home/me/${'long-folder-name-'.repeat(11)}`, 'Notes', 'build', 'logs', 'api']
    })
})

/** Orca's own move failed again and again, with a project still to move. */
export const ownMoveKeepsFailing = defineFixture({
  width: 640,
  store: { repos: [legacyRepo('api')] },
  render: () => {
    useWslMoveOrchestratorStatus.setState({
      records: {
        ubuntu: {
          distro: 'Ubuntu',
          state: {
            kind: 'backoff',
            nextAttemptAt: 1,
            reason: 'wsl_move_scope_changed',
            detail: 'unsaved-text-not-kept',
            retries: 3
          },
          attempts: 0,
          appVersion: '1.0.0',
          updatedAt: 0
        }
      },
      choicesLoaded: true
    })
    return <WslHostRow {...props} />
  }
})
