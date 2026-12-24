import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rememberManagedAgentRelease } from '../managed-agent-cli/managed-agent-cli-registry'
import { resolveOpenCodeCommandForDelete } from './command'

const mocks = vi.hoisted(() => ({
  readGuestWindowsDriveMountsAsync: vi.fn<() => Promise<readonly string[]>>(async () => []),
  resolveCliCommandAsync: vi.fn<(name: string) => Promise<string>>(async (name) => name),
  resolveGuestNativeProgramAsync: vi.fn<(name: string) => Promise<string | null>>(async () => null)
}))

vi.mock('../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveCliCommandAsync: mocks.resolveCliCommandAsync
}))

vi.mock('../wsl/filesystem/wsl-guest-windows-drive-path', () => ({
  readGuestWindowsDriveMountsAsync: mocks.readGuestWindowsDriveMountsAsync,
  resolveGuestNativeProgram: vi.fn(),
  resolveGuestNativeProgramAsync: mocks.resolveGuestNativeProgramAsync
}))

const managedRelease = resolve('/managed', 'opencode2', '2.4.0')
const managedExecutable = join(
  managedRelease,
  process.platform === 'win32' ? 'opencode.exe' : 'opencode'
)

describe('resolveOpenCodeCommandForDelete', () => {
  afterEach(() => {
    rememberManagedAgentRelease('opencode2', null)
    mocks.readGuestWindowsDriveMountsAsync.mockReset().mockResolvedValue([])
    mocks.resolveCliCommandAsync.mockReset().mockImplementation(async (name) => name)
    mocks.resolveGuestNativeProgramAsync.mockReset().mockResolvedValue(null)
  })

  it("uses Orca's managed opencode2 copy when no user install is found", async () => {
    rememberManagedAgentRelease('opencode2', managedRelease)

    expect(await resolveOpenCodeCommandForDelete()).toBe(managedExecutable)

    mocks.readGuestWindowsDriveMountsAsync.mockResolvedValue(['/mnt/c'])
    expect(await resolveOpenCodeCommandForDelete()).toBe(managedExecutable)
  })

  it("prefers the user's own opencode2 or opencode install over the managed copy", async () => {
    rememberManagedAgentRelease('opencode2', managedRelease)
    const userOpenCode2 = resolve('/usr', 'local', 'bin', 'opencode2')
    const userOpenCode = resolve('/usr', 'local', 'bin', 'opencode')

    mocks.resolveCliCommandAsync.mockImplementation(async (name) =>
      name === 'opencode2' ? userOpenCode2 : name
    )
    expect(await resolveOpenCodeCommandForDelete()).toBe(userOpenCode2)

    mocks.resolveCliCommandAsync.mockImplementation(async (name) =>
      name === 'opencode' ? userOpenCode : name
    )
    expect(await resolveOpenCodeCommandForDelete()).toBe(userOpenCode)
  })
})
