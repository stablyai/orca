import { expect, it } from 'vitest'
import { RUST_PTY_HANDOVER_PROTOCOL_VERSION } from './daemon-protocol-version'
import { canTransferBetweenProtocols } from '../launch/daemon-live-handover-gate'

// v75 moved detached orca-terminal-host from pty-host-v1 to pty-host-v2 (Unix PTY pixel dimensions).
// Pre-v75 daemons stay attached via legacy adapters instead of handing over an old pty-host-v1 binary.
it('declines cross-protocol handover from pre-v75 pty-host-v1 daemons into v75+', () => {
  expect(RUST_PTY_HANDOVER_PROTOCOL_VERSION).toBeGreaterThanOrEqual(75)
  expect(
    canTransferBetweenProtocols(
      {
        protocolVersion: 74,
        socketPath: '/tmp/daemon-v74.sock',
        tokenPath: '/tmp/daemon-v74.token',
        pidPath: '/tmp/daemon-v74.pid'
      },
      {
        protocolVersion: 75,
        socketPath: '/tmp/daemon-v75.sock',
        tokenPath: '/tmp/daemon-v75.token'
      }
    )
  ).toBe(false)
  expect(
    canTransferBetweenProtocols(
      {
        protocolVersion: 75,
        socketPath: '/tmp/daemon-v75.sock',
        tokenPath: '/tmp/daemon-v75.token',
        pidPath: '/tmp/daemon-v75.pid'
      },
      {
        protocolVersion: 76,
        socketPath: '/tmp/daemon-v76.sock',
        tokenPath: '/tmp/daemon-v76.token'
      }
    )
  ).toBe(true)
})
