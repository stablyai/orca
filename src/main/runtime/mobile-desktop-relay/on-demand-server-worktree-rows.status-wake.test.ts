// E9: a phone's row poll or a row notice reads a relayed WSL host's rows (worktree.ps) on the
// phone's behalf, but nobody asked for it. Untagged, the phone gate took it for a person's call:
// it reset the status read's once-per-interval wake allowance and counted as host use, so status
// probes woke an idle-stopped host again and again (as #66661 found for grant syncs).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  isWslHostIdleStopped,
  noteWslHostIdleStop,
  wakeWslHostAfterIdleStop
} from '../../wsl/host-lifecycle/wsl-host-idle-stop'
import { phoneWakeFor, WslHostPhoneGate } from '../../wsl/host-lifecycle/wsl-host-phone-reach'
import type { WslOrcadConnection } from '../../wsl/orcad/wsl-orcad-connection-types'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'

vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))

const ENVIRONMENT_ID = 'wsl-row-reads'
const bridge: WslOrcadConnection = {
  distro: 'Ubuntu',
  environmentId: ENVIRONMENT_ID,
  localPort: 4000,
  remotePort: 5000,
  fullVersion: '1.0.0',
  pid: 1,
  linuxUser: null,
  defaultLinuxUser: null,
  pairingOffer: '',
  deferredUpdate: null,
  close: async () => {}
}

afterEach(() => vi.useRealTimers())

describe('a relayed WSL host’s row reads for a phone', () => {
  it('never reset the status read’s wake allowance', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-13T09:00:00Z'))
    const wakes: string[] = []
    const gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId: ENVIRONMENT_ID, distro: 'Ubuntu' }],
      connector: {
        get: () => (isWslHostIdleStopped(ENVIRONMENT_ID) ? null : bridge),
        reachability: async () => 'available'
      },
      isEnabled: () => true,
      hasServerFiles: () => true,
      wakeIdleStopped: async (environmentId) => {
        wakes.push(environmentId)
        await wakeWslHostAfterIdleStop(environmentId, async () => {})
        return true
      }
    })
    const listing = (): MobileDesktopRelayListing => ({
      environments: [
        {
          id: ENVIRONMENT_ID,
          name: 'Ubuntu',
          wslDistro: 'Ubuntu',
          pairingRevision: 1,
          runtimeId: 'rt'
        }
      ],
      statusByEnvironmentId: new Map([
        [
          ENVIRONMENT_ID,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: health reads only the protocol fields.
          {
            status: {
              runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
              minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
            },
            checkedAt: 1
          } as unknown as RuntimeEnvironmentStatus
        ]
      ]),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    })
    const reads: string[] = []
    // As runtime-environment-mobile-relay-hosts prepares a call: its wake class reaches the gate.
    const call: MobileDesktopRelayHosts['call'] = async (host, method, _params, options) => {
      await gate.requireRunningWithoutStart(
        host.environmentId,
        phoneWakeFor(method, options?.background === true)
      )
      reads.push(method)
      return { id: 'r', ok: true, result: { worktrees: [] }, _meta: { runtimeId: 'rt' } }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reader uses only these.
    const hosts = { list: () => listing(), call } as unknown as MobileDesktopRelayHosts
    const rows = new OnDemandServerWorktreeRows(hosts)

    // A phone's status probe wakes the idle-stopped host, using up the status allowance.
    noteWslHostIdleStop(ENVIRONMENT_ID)
    await gate.requireRunningWithoutStart(ENVIRONMENT_ID, phoneWakeFor('status.get'))
    expect(wakes).toHaveLength(1)

    // Its row poll then reads the awake host's rows (worktree.ps, sent in parts).
    await rows.refresh(ENVIRONMENT_ID)
    expect(reads.length).toBeGreaterThan(0)

    // Idle again; the next probe, well inside the interval, must not wake it.
    noteWslHostIdleStop(ENVIRONMENT_ID)
    vi.setSystemTime(new Date('2026-12-13T09:07:00Z'))
    await expect(
      gate.requireRunningWithoutStart(ENVIRONMENT_ID, phoneWakeFor('status.get'))
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(wakes).toHaveLength(1)
  })
})
