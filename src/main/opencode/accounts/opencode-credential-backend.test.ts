import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  noteLaunchReleasesRecorded,
  rememberManagedAgentRelease
} from '../../managed-agent-cli/managed-agent-cli-registry'
import { RUNTIME_RELEASE_RECEIPT } from '../../node-runtime/managed-runtime-release'
import { provideInstalledManagedAgents } from '../../preflight/managed-agent-detection'
import {
  detectOpenCodeCredentialBackend,
  resetOpenCodeCredentialBackendProbes
} from './opencode-credential-backend'

const profile = vi.hoisted(() => ({ directory: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => profile.directory
}))

async function writeScript(file: string, body: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `#!/bin/sh\n${body}\n`)
  await chmod(file, 0o755)
}

describe.skipIf(process.platform === 'win32')('detectOpenCodeCredentialBackend', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'opencode-backend-'))
    resetOpenCodeCredentialBackendProbes()
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  // Version managers put a shim on PATH whose realpath is the manager, not opencode.
  it('probes a mise shim through its PATH name, not the mise binary', async () => {
    const mise = path.join(root, 'mise', 'bin', 'mise')
    await writeScript(
      mise,
      'case "${0##*/}" in opencode) echo "1.14.2" ;; *) echo "2025.11.3 macos-arm64" ;; esac'
    )
    const shims = path.join(root, 'mise', 'shims')
    await mkdir(shims, { recursive: true })
    await symlink(mise, path.join(shims, 'opencode'))

    await expect(detectOpenCodeCredentialBackend({ PATH: shims }, root)).resolves.toEqual({
      backend: 'v1',
      managedCopy: false
    })
  })

  it("reads the backend from Orca's copies without running them, before and after launch reclaim", async () => {
    profile.directory = root
    const runs = path.join(root, 'runs')
    const installManagedCopy = async (agent: string, version: string): Promise<string> => {
      const release = path.join(root, 'agent-runtimes', agent, version)
      await writeScript(path.join(release, 'opencode'), `echo run >> "${runs}"\nexit 1`)
      const receipt = {
        releaseId: 'a'.repeat(64),
        version,
        platform: process.platform,
        arch: process.arch,
        members: [{ path: 'opencode', bytes: (await stat(path.join(release, 'opencode'))).size }]
      }
      await writeFile(path.join(release, RUNTIME_RELEASE_RECEIPT), JSON.stringify(receipt))
      return release
    }
    const release = await installManagedCopy('opencode2', '2.4.3')
    provideInstalledManagedAgents(async () => ['opencode2'])
    try {
      const environment = { PATH: path.join(root, 'empty') }
      const expected = { backend: 'v2', managedCopy: true }
      await expect(detectOpenCodeCredentialBackend(environment, root)).resolves.toEqual(expected)
      rememberManagedAgentRelease('opencode2', release)
      noteLaunchReleasesRecorded()
      await expect(detectOpenCodeCredentialBackend(environment, root)).resolves.toEqual(expected)

      const v1 = await installManagedCopy('opencode', '1.18.31')
      rememberManagedAgentRelease('opencode', v1)
      await expect(detectOpenCodeCredentialBackend(environment, root)).resolves.toBeNull()
      rememberManagedAgentRelease('opencode2', null)
      await expect(detectOpenCodeCredentialBackend(environment, root)).resolves.toEqual({
        backend: 'v1',
        managedCopy: true
      })
      await expect(stat(runs)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      provideInstalledManagedAgents(async () => [])
      rememberManagedAgentRelease('opencode', null)
      rememberManagedAgentRelease('opencode2', null)
    }
  })
})
