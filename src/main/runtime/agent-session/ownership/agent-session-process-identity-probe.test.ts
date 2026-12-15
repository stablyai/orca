import { afterEach, expect, it, vi } from 'vitest'
import type { WindowsProcessIdentityRow } from '../../../windows/windows-process-table'
import { probeAgentSessionProcessIdentity } from './agent-session-process-identity-probe'

const { requireNative } = vi.hoisted(() => ({ requireNative: vi.fn() }))
vi.mock('../../../../shared/runtime/install-sibling-require', () => ({
  installSiblingRequire: () => requireNative
}))
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform)
  vi.restoreAllMocks()
})

it('releases a Windows owner denied by OpenProcess only when the process table omits its PID', async () => {
  const identity = {
    hostId: 'host',
    pid: process.pid + 1,
    processStartTimeMs: null,
    spawnToken: ''
  }
  const self = { pid: process.pid, ppid: 1, name: 'node.exe' }
  const getAllProcesses =
    vi.fn<(callback: (rows: WindowsProcessIdentityRow[] | Error) => void) => void>()
  getAllProcesses
    .mockImplementationOnce((callback) => callback([self]))
    .mockImplementationOnce((callback) =>
      callback([self, { pid: identity.pid, ppid: 1, name: 'owner.exe' }])
    )
    .mockImplementationOnce((callback) => callback(new Error('process table unavailable')))
    .mockImplementation((callback) => callback([self]))
  const native = {
    ProcessDataFlag: { None: 0, CommandLine: 2, CreationTime: 4 },
    supportedProcessDataFlags: 4,
    getSnapshotProcessCreationTime: () => undefined,
    getAllProcesses
  }
  requireNative.mockReturnValue(native)
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('permission denied'), { code: 'EPERM' })
  })
  const args = { identity }

  await expect(probeAgentSessionProcessIdentity(args)).resolves.toEqual({ outcome: 'pid-absent' })
  await expect(probeAgentSessionProcessIdentity(args)).resolves.toMatchObject({
    outcome: 'indeterminate'
  })
  await expect(probeAgentSessionProcessIdentity(args)).resolves.toMatchObject({
    outcome: 'indeterminate'
  })
  Reflect.deleteProperty(native, 'getSnapshotProcessCreationTime')
  await expect(probeAgentSessionProcessIdentity(args)).resolves.toMatchObject({
    outcome: 'indeterminate'
  })
})
