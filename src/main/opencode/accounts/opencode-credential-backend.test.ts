import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  detectOpenCodeCredentialBackend,
  resetOpenCodeCredentialBackendProbes
} from './opencode-credential-backend'

async function writeScript(file: string, body: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `#!/bin/sh\n${body}\n`)
  await chmod(file, 0o755)
}

// Version managers put a shim on PATH whose realpath is the manager, not opencode.
describe.skipIf(process.platform === 'win32')('version-manager shims', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'opencode-backend-'))
    resetOpenCodeCredentialBackendProbes()
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('probes a mise shim through its PATH name, not the mise binary', async () => {
    const mise = path.join(root, 'mise', 'bin', 'mise')
    await writeScript(
      mise,
      'case "${0##*/}" in opencode) echo "1.14.2" ;; *) echo "2025.11.3 macos-arm64" ;; esac'
    )
    const shims = path.join(root, 'mise', 'shims')
    await mkdir(shims, { recursive: true })
    await symlink(mise, path.join(shims, 'opencode'))

    await expect(detectOpenCodeCredentialBackend({ PATH: shims }, root)).resolves.toBe('v1')
  })
})
