import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as CommandPathReads from '../ipc/command-path/command-path-reads'
import {
  createSilentFolderGuard,
  type PathFolderGuard
} from '../ipc/command-path/command-path-reads'
import { detectAgentCommandsOnHost } from './agent-command-detection'
import { scanInstalledAgents } from './installed-agent-detection'

vi.mock('../ipc/command-path/command-path-reads', async (importOriginal) => {
  const actual = await importOriginal<typeof CommandPathReads>()
  return { ...actual, createSilentFolderGuard: vi.fn(actual.createSilentFolderGuard) }
})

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

it.skipIf(process.platform === 'win32')(
  'does not bring back a removed agent when the scan that saw it ends last',
  async () => {
    root = await mkdtemp(path.join(tmpdir(), 'agent-commands-'))
    const healthy = path.join(root, 'healthy')
    const mount = path.join(root, 'mount')
    await mkdir(healthy)
    await mkdir(mount)
    const agent = path.join(healthy, 'removed-agent')
    await writeFile(agent, '#!/bin/sh\n', { mode: 0o755 })
    vi.stubEnv('PATH', `${healthy}:${mount}`)
    vi.stubEnv('HOME', root)
    const scan = (silentFolders: PathFolderGuard) =>
      detectAgentCommandsOnHost(['removed-agent', 'missing-agent'], { silentFolders })

    const atMount = Promise.withResolvers<void>()
    const mountGivenUp = Promise.withResolvers<void>()
    const silent = guardWithSilentFolder(mount)
    const heldUp = scan({
      ...silent,
      answers: async (folder) => {
        if (folder === mount) {
          atMount.resolve()
          await mountGivenUp.promise
        }
        return silent.answers(folder)
      }
    })
    await atMount.promise
    await rm(agent)
    await expect(scan(createSilentFolderGuard())).resolves.toEqual(new Set())
    mountGivenUp.resolve()
    await expect(heldUp).resolves.toEqual(new Set(['removed-agent']))

    await expect(scan(silent)).resolves.toEqual(new Set())
  }
)

it.skipIf(process.platform === 'win32')(
  'calls the list incomplete only for an agent that no full scan of this PATH looked for',
  async () => {
    root = await mkdtemp(path.join(tmpdir(), 'agent-commands-'))
    const healthy = path.join(root, 'healthy')
    const mount = path.join(root, 'mount')
    await mkdir(healthy)
    await mkdir(mount)
    vi.stubEnv('PATH', `${healthy}:${mount}`)
    vi.stubEnv('HOME', root)
    const scan = () =>
      scanInstalledAgents(undefined, { onlyTuiAgent: 'autohand', skipSilentFolders: true })
    const scanPastSilentFolder = (silent: string) => {
      vi.mocked(createSilentFolderGuard).mockReturnValueOnce(guardWithSilentFolder(silent))
      return scan()
    }

    await expect(scanPastSilentFolder(mount)).resolves.toEqual({ agents: [], incomplete: true })
    await expect(scan()).resolves.toEqual({ agents: [] })
    await expect(scanPastSilentFolder(mount)).resolves.toEqual({ agents: [] })

    const added = path.join(root, 'added')
    vi.stubEnv('PATH', `${healthy}:${mount}:${added}`)
    await expect(scanPastSilentFolder(added)).resolves.toEqual({ agents: [], incomplete: true })
  }
)
