import { describe, expect, it } from 'vitest'
import { isNodeRuntimeTarget, SERVER_TARGETS } from '#shared/node-runtime/node-runtime-pin'
import {
  getRemoteHostPlatform,
  parseUnameToRelayPlatform,
  type RelayPlatform
} from './ssh-remote-platform'

const RELAY_PLATFORMS: readonly RelayPlatform[] = [
  'linux-x64',
  'linux-arm64',
  'linux-riscv64',
  'darwin-x64',
  'darwin-arm64',
  'win32-x64',
  'win32-arm64'
]

describe('parseUnameToRelayPlatform', () => {
  it('maps every uname spelling Orca can reach to a bundled platform', () => {
    expect(parseUnameToRelayPlatform('Linux', 'x86_64')).toBe('linux-x64')
    expect(parseUnameToRelayPlatform('Linux', 'aarch64')).toBe('linux-arm64')
    expect(parseUnameToRelayPlatform('Linux', 'riscv64')).toBe('linux-riscv64')
    expect(parseUnameToRelayPlatform('Linux', 'RISCV64')).toBe('linux-riscv64')
    expect(parseUnameToRelayPlatform('Darwin', 'arm64')).toBe('darwin-arm64')
    expect(parseUnameToRelayPlatform('MINGW64_NT-10.0', 'AMD64')).toBe('win32-x64')
  })

  it('refuses architectures without a bundled server instead of guessing', () => {
    expect(parseUnameToRelayPlatform('Linux', 'riscv32')).toBeNull()
    expect(parseUnameToRelayPlatform('Linux', 'ppc64le')).toBeNull()
    expect(parseUnameToRelayPlatform('Linux', 'loongarch64')).toBeNull()
    expect(parseUnameToRelayPlatform('FreeBSD', 'riscv64')).toBeNull()
    expect(parseUnameToRelayPlatform('Darwin', 'riscv64')).toBeNull()
    expect(parseUnameToRelayPlatform('Windows_NT', 'riscv64')).toBeNull()
  })
})

describe('getRemoteHostPlatform', () => {
  it('describes linux-riscv64 as a POSIX Linux host with arch riscv64', () => {
    expect(getRemoteHostPlatform('linux-riscv64')).toEqual({
      relayPlatform: 'linux-riscv64',
      os: 'linux',
      arch: 'riscv64',
      pathFlavor: 'posix',
      commandDialect: 'posix',
      pathSeparator: '/',
      pathDelimiter: ':'
    })
  })

  it('has platform info for every relay platform', () => {
    for (const platform of RELAY_PLATFORMS) {
      expect(getRemoteHostPlatform(platform).relayPlatform).toBe(platform)
    }
  })

  it('derives a pinned glibc runtime target for every Linux platform', () => {
    // resolveOrcadDeploymentTargetFacts composes `linux-${host.arch}-${libc}`; an arch without a pin has no runtime.
    for (const platform of RELAY_PLATFORMS.filter((candidate) => candidate.startsWith('linux-'))) {
      const target = `linux-${getRemoteHostPlatform(platform).arch}-glibc`
      expect(isNodeRuntimeTarget(target), `${platform} -> ${target}`).toBe(true)
      expect(SERVER_TARGETS).toContain(target)
    }
  })
})
