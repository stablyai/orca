import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import { isPathAllowed } from '../../filesystem/access/filesystem-auth'
import {
  registerFilesystemHostBrowseHandlers,
  resolveHostBrowseEntry,
  withMappedDriveLetter
} from './filesystem-host-browse-handlers'

vi.mock('electron', () => ({ ipcMain: {} }))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: allowed-root lookups read only these five accessors.
const store = {
  getRepos: () => [],
  getProjects: () => [],
  getProjectGroups: () => [],
  getFolderWorkspaces: () => [],
  getSettings: () => ({})
} as unknown as Store

let root: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-host-browse-')))
  await mkdir(join(root, 'workspace'))
  await mkdir(join(root, 'outside'))
  await writeFile(join(root, 'outside', 'notes.txt'), 'hi')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('rejects relative and null-byte paths', async () => {
  await expect(resolveHostBrowseEntry('outside/notes.txt')).rejects.toThrow(/absolute/)
  await expect(resolveHostBrowseEntry(`${root}\0x`)).rejects.toThrow(/null bytes/)
})

it("keeps a drive letter only for the drive's own share, so a link to another share needs approval", () => {
  const notes = '\\\\nas\\team\\notes.txt'
  expect(withMappedDriveLetter(notes, 'Z:\\', '\\\\nas\\team\\')).toBe('Z:\\notes.txt')
  expect(withMappedDriveLetter(notes, 'Z:\\', '\\\\nas\\other\\')).toBe(notes)
  expect(withMappedDriveLetter(notes, 'C:\\', 'C:\\')).toBe(notes)
})

it('browses outside the workspace, through a workspace link too, without granting access', async () => {
  const outside = join(root, 'outside')
  const link = join(root, 'workspace', 'link')
  await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  const handlers = new Map<string, (event: never, args: never) => unknown>()
  registerFilesystemHostBrowseHandlers({
    handle: (channel, handler) => void handlers.set(channel, handler)
  })
  const invoke = (channel: string, args: unknown) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: args match each channel's handler.
    handlers.get(channel)?.(null as never, args as never)

  await expect(invoke('fs:browseHostDir', { dirPath: outside })).resolves.toMatchObject({
    resolvedPath: outside,
    entries: [{ name: 'notes.txt' }]
  })
  await expect(
    invoke('fs:resolveHostBrowseEntry', {
      targetPath: join(link, 'notes.txt'),
      workspaceRoot: join(root, 'workspace')
    })
  ).resolves.toEqual({
    kind: 'file',
    realPath: join(outside, 'notes.txt'),
    workspaceRelativePath: null
  })
  await expect(isPathAllowed(outside, store)).resolves.toBe(false)
  await expect(isPathAllowed(join(outside, 'notes.txt'), store)).resolves.toBe(false)
})
