import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createSilentFolderGuard,
  type PathFolderGuard
} from '../ipc/command-path/command-path-reads'
import { detectAgentCommandsOnHost } from './agent-command-detection'

let root = ''
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

function guardWithSilentFolder(silent: string): PathFolderGuard {
  return {
    answers: async (folder) => folder !== silent,
    read: async (folder, _key, read) => (folder === silent ? null : read()),
    sawSilence: true
  }
}

// #54120: a mount that stalls during a refresh must not drop its agents from a list that had them.
it.skipIf(process.platform === 'win32')(
  'keeps a known agent whose folder goes silent, until that folder answers without it',
  async () => {
    root = await mkdtemp(path.join(tmpdir(), 'agent-commands-'))
    const healthy = path.join(root, 'healthy')
    const mount = path.join(root, 'mount')
    await mkdir(healthy)
    await mkdir(mount)
    await writeFile(path.join(healthy, 'healthy-agent'), '#!/bin/sh\n', { mode: 0o755 })
    await writeFile(path.join(mount, 'mounted-agent'), '#!/bin/sh\n', { mode: 0o755 })
    vi.stubEnv('PATH', `${mount}:${healthy}`)
    vi.stubEnv('HOME', root)
    const scan = (silentFolders: PathFolderGuard) =>
      detectAgentCommandsOnHost(['healthy-agent', 'mounted-agent', 'new-agent'], { silentFolders })

    await expect(scan(guardWithSilentFolder(mount))).resolves.toEqual(new Set(['healthy-agent']))
    await expect(scan(createSilentFolderGuard())).resolves.toEqual(
      new Set(['healthy-agent', 'mounted-agent'])
    )

    await writeFile(path.join(healthy, 'new-agent'), '#!/bin/sh\n', { mode: 0o755 })
    await rm(path.join(mount, 'mounted-agent'))
    await expect(scan(guardWithSilentFolder(mount))).resolves.toEqual(
      new Set(['healthy-agent', 'mounted-agent', 'new-agent'])
    )
    await expect(scan(createSilentFolderGuard())).resolves.toEqual(
      new Set(['healthy-agent', 'new-agent'])
    )
  }
)
