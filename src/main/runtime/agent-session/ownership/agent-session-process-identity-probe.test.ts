import { afterEach, expect, it, vi } from 'vitest'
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

it('proves an EPERM Windows PID gone only when a complete process table omits it', async () => {
  const pid = process.pid + 1
  const self = { pid: process.pid, ppid: 1, name: 'node.exe' }
  const tables: unknown[] = [[self], [self, { pid, ppid: 1, name: 'owner.exe' }], new Error('x')]
  const native = {
    ProcessDataFlag: { None: 0, CommandLine: 2, CreationTime: 4 },
    supportedProcessDataFlags: 4,
    getSnapshotProcessCreationTime: (): number | undefined => undefined,
    getAllProcesses: (callback: (rows: unknown) => void) => callback(tables.shift() ?? [self])
  }
  requireNative.mockReturnValue(native)
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
  })
  const probe = () =>
    probeAgentSessionProcessIdentity({
      identity: { hostId: 'host', pid, processStartTimeMs: null, spawnToken: '' }
    }).then((result) => result.outcome)

  expect(await probe()).toBe('pid-absent')
  // Listed, unreadable, and an addon that cannot reject truncated walks all stay unproven.
  expect(await probe()).toBe('indeterminate')
  expect(await probe()).toBe('indeterminate')
  Reflect.deleteProperty(native, 'getSnapshotProcessCreationTime')
  expect(await probe()).toBe('indeterminate')
})
