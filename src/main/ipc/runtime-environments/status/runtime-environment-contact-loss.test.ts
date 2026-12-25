import { afterEach, expect, it } from 'vitest'
import { runtimeHostStatusFailure } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { publishSystemResume } from '../../../power/system-power-lifecycle'
import { WslHostStatusBoard } from '../../../wsl/host-lifecycle/wsl-host-status-board'
import { createRuntimeEnvironmentStatusOwner } from './runtime-environment-status-owner'
import {
  clearRuntimeEnvironmentContactLoss,
  isRuntimeEnvironmentUnanswered,
  noteRuntimeEnvironmentSharedControlContact,
  noteRuntimeEnvironmentStatusContact
} from './runtime-environment-contact-loss'

const id = 'wsl:ubuntu'
const second = 1_000

const fail = (atSeconds: number, code = 'remote_runtime_unavailable') =>
  noteRuntimeEnvironmentStatusContact(id, runtimeHostStatusFailure(code, ''), atSeconds * second)
const unanswered = () => isRuntimeEnvironmentUnanswered(id)

afterEach(() => clearRuntimeEnvironmentContactLoss(id))

it('calls a host unanswered once checks failed for a minute, until it answers', () => {
  expect(unanswered()).toBe(false)
  fail(0)
  fail(20)
  fail(40)
  expect(unanswered()).toBe(false)
  fail(61)
  expect(unanswered()).toBe(true)
  noteRuntimeEnvironmentSharedControlContact(
    id,
    { state: 'ready', reconnectAttempt: 0 },
    70 * second
  )
  expect(unanswered()).toBe(false)
})

it('does not count two failures far apart, or checks Orca itself refused', () => {
  fail(0)
  fail(120)
  expect(unanswered()).toBe(false)
  for (const at of [150, 180, 210]) {
    fail(at, 'runtime_manually_disconnected')
  }
  expect(unanswered()).toBe(false)
})

it('starts the minute again after a resume, but keeps a host already unanswered', () => {
  fail(0)
  fail(20)
  publishSystemResume()
  fail(100)
  fail(110)
  fail(120)
  expect(unanswered()).toBe(false)
  fail(161)
  expect(unanswered()).toBe(true)
  publishSystemResume()
  fail(10_000)
  expect(unanswered()).toBe(true)
})

it('drops failures from before the server came up, not ones while it stayed ready', () => {
  const board = new WslHostStatusBoard(() => {})
  const set = (state: 'connecting' | 'ready') =>
    board.set({ environmentId: id, distro: 'Ubuntu', state, detail: null })
  const goSilent = () => [0, 30, 61].forEach((at) => fail(at))
  set('connecting')
  goSilent()
  set('ready')
  expect(unanswered()).toBe(false)
  goSilent()
  set('ready')
  expect(unanswered()).toBe(true)
})

// Any other server is reached over the network, whose loss would read as the server's silence.
it.each([
  ['a WSL host', { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 } as const, true],
  ['any other server', undefined, undefined]
])('publishes the silence of %s: %s', (_name, orcadDeployment, expected) => {
  const owner = createRuntimeEnvironmentStatusOwner(
    '/tmp',
    {
      id,
      name: 'Ubuntu',
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      runtimeId: null,
      preferredEndpointId: 'e',
      endpoints: [
        {
          id: 'e',
          kind: 'websocket',
          label: 'Ubuntu',
          endpoint: 'ws://127.0.0.1:1',
          deviceToken: 't',
          publicKeyB64: 'a'
        }
      ],
      orcadDeployment
    },
    {
      isReady: () => false,
      request: () => new Promise(() => {}),
      establish: () => {},
      pause: () => {},
      noteHostCapabilities: () => {}
    }
  )
  for (const at of [0, 30, 61]) {
    fail(at)
  }
  owner.connectionChanged('disconnected')
  expect(owner.read().unanswered).toBe(expected)
  owner.dispose()
})
