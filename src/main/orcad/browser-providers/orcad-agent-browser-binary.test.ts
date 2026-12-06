import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  agentBrowserDependencyBinaryPath,
  orcadAgentBrowserNativeName
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import { orcadAgentBrowserCandidates } from './orcad-agent-browser-binary'

/** The headless server layout: `<release>/orcad/orcad-server.js` with the driver under `orcad/node_modules`. */
const SERVER_ENTRY_DIR = '/opt/orca/releases/1.4.291/orcad'

describe('orcadAgentBrowserCandidates', () => {
  it('probes the slot node_modules a bare-server tarball installs the driver into', () => {
    expect(
      orcadAgentBrowserCandidates({
        entryDir: SERVER_ENTRY_DIR,
        checkoutRoot: null,
        platformName: 'linux',
        architecture: 'x64'
      })
    ).toContain(
      join(SERVER_ENTRY_DIR, ...agentBrowserDependencyBinaryPath('linux', 'x64', 'glibc'))
    )
  })

  it('keeps the coexisting flat driver beside the entry first', () => {
    const candidates = orcadAgentBrowserCandidates({
      entryDir: SERVER_ENTRY_DIR,
      checkoutRoot: null,
      platformName: 'linux',
      architecture: 'x64'
    })
    expect(candidates[0]).toBe(
      join(SERVER_ENTRY_DIR, orcadAgentBrowserNativeName('linux', 'x64', 'glibc'))
    )
  })

  it('probes both libcs on linux and only glibc elsewhere', () => {
    const linux = orcadAgentBrowserCandidates({
      entryDir: '/srv/orca',
      checkoutRoot: null,
      platformName: 'linux',
      architecture: 'arm64'
    })
    expect(linux.some((path) => path.includes('cli-linux-arm64-musl'))).toBe(true)
    const mac = orcadAgentBrowserCandidates({
      entryDir: '/Applications/Orca.app/Contents/Resources',
      checkoutRoot: null,
      platformName: 'darwin',
      architecture: 'arm64'
    })
    expect(mac.some((path) => path.includes('musl'))).toBe(false)
  })

  it('still ignores a checkout node_modules that a packaged install does not have', () => {
    const candidates = orcadAgentBrowserCandidates({
      entryDir: SERVER_ENTRY_DIR,
      checkoutRoot: '/home/dev/orca',
      platformName: 'linux',
      architecture: 'x64'
    })
    expect(candidates.some((path) => path.startsWith(join('/home/dev/orca', 'node_modules')))).toBe(
      true
    )
  })
})
