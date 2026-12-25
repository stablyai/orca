import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { RuntimeFileReads } from './file-reads'
import { RuntimeFileMutations } from './file-mutations'
import { requireRuntimeFileProvider, type ResolvedRuntimeFileWorktree } from './file-target'

let base: string
let home: string
let project: string

function storeWithFloatingCwd(cwd: string, trusted: string[]): RuntimeStore {
  const settings = {
    workspaceDir: '',
    nestWorkspaces: false,
    floatingTerminalCwd: cwd,
    floatingTerminalTrustedCwds: trusted
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization reads only these members.
  return {
    getRepos: () => [],
    getProjects: () => [],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getSettings: () => settings
  } as unknown as RuntimeStore
}

beforeEach(async () => {
  invalidateAuthorizedRootsCache()
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-runtime-floating-root-')))
  home = join(base, 'home')
  project = join(base, 'project')
  await mkdir(home)
  await mkdir(project)
  await writeFile(join(home, 'secret.txt'), 'x')
  await writeFile(join(project, 'index.html'), 'x')
  installFakeAppEnvironment({
    getPath: (name) => (name === 'home' ? home : join(base, 'user-data'))
  })
  initOrcaProfilePaths()
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

async function linkedScratch() {
  const profile = join(base, 'user-data')
  const root = join(profile, 'chat-scratch')
  const session = 'a'.repeat(32)
  const folder = join(root, session)
  const realRoot = join(project, 'storage')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await mkdir(profile)
  await mkdir(realRoot)
  await symlink(realRoot, root, linkType)
  await mkdir(folder)
  const store = storeWithFloatingCwd(project, [project])
  const host = {
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the scratch selector and its path are used.
      worktree: { path: folder, id: `path:${folder}` } as ResolvedRuntimeFileWorktree,
      executionHostId: 'local' as const
    })
  }
  const files = requireRuntimeFileProvider({ executionHostId: 'local' }, host)
  return { folder, realRoot, session, linkType, host, files, selector: `path:${folder}` }
}

it('denies workspace reads and changes to chat captures through a linked scratch root and aliases', async () => {
  const { folder, realRoot, session, linkType, host, files, selector } = await linkedScratch()
  const reads = new RuntimeFileReads(host)
  for (const name of ['.orca-browser-screenshots', '.orca-computer-use']) {
    const dir = join(folder, name)
    const file = 'sample-screenshot.png'
    const capture = join(dir, file)
    const relativePath = join(name, file)
    const alias = join(folder, `${name}-alias`)
    await mkdir(dir)
    await writeFile(join(dir, '.orca-cli-captures-v1'), '')
    await writeFile(capture, 'original')
    await symlink(join(realRoot, session, name), alias, linkType)
    await expect(reads.readFileExplorerChunk(selector, relativePath, 0, 4)).rejects.toThrow(
      /private/i
    )
    await expect(reads.readFileExplorerPreview(selector, relativePath)).rejects.toThrow(/private/i)
    await expect(
      reads.readDocPreviewFile(selector, relativePath, relativePath, null, [])
    ).rejects.toThrow(/private/i)
    await expect(files.copy(capture, join(project, file))).rejects.toThrow(/private/i)
    await expect(files.stat(join(alias, file))).rejects.toThrow(/private/i)
    await expect(files.deletePath(join(alias, file), false)).rejects.toThrow(/private/i)
    await expect(files.deletePath(dir, true)).rejects.toThrow(/private/i)
    await expect(files.renameNoClobber(dir, join(folder, 'moved'))).rejects.toThrow(/private/i)
    await expect(files.writeFile(capture, 'replacement')).rejects.toThrow(/private/i)
    const variant = join(folder, name.toUpperCase())
    if (await mkdir(variant, { recursive: true })) {
      await files.writeFile(join(variant, 'note.txt'), 'editable')
      await files.deletePath(variant, true)
    } else {
      await expect(files.deletePath(variant, true)).rejects.toThrow(/private/i)
    }
    expect(await readFile(capture, 'utf8')).toBe('original')
  }
  await expect(files.deletePath(folder, true)).rejects.toThrow(/private/i)
  const legacy = join(folder, 'orca-browser-screenshots')
  await mkdir(legacy)
  const note = join(legacy, 'note.md')
  await files.writeFile(note, 'editable')
  await files.deletePath(note, false)
  await expect(readFile(note)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects the first chunk inside a capture directory and cleans authorized temps on refusal', async () => {
  const { folder, host, files, selector } = await linkedScratch()
  const mutations = new RuntimeFileMutations(host)
  const name = '.orca-browser-screenshots'
  const dir = join(folder, name)
  const relativePath = join(name, 'image.png')
  await mkdir(dir)
  await writeFile(join(dir, '.orca-cli-captures-v1'), '')
  await writeFile(join(folder, relativePath), 'original')
  for (const kind of ['save', 'upload']) {
    const temp = `.orca-${kind}-123-abc`
    const sibling = join(dir, temp)
    await expect(files.writeFileBase64Chunk(sibling, 'YQ==', false)).rejects.toThrow(/private/i)
    await expect(readFile(sibling)).rejects.toMatchObject({ code: 'ENOENT' })
    await files.writeFileBase64Chunk(join(folder, temp), 'YQ==', false)
    const args = [undefined, undefined, 'local'] as const
    const commit =
      kind === 'save'
        ? mutations.replaceFileExplorerFileWithUpload(selector, temp, relativePath, {}, ...args)
        : mutations.commitFileExplorerUpload(selector, temp, relativePath, ...args)
    await expect(commit).rejects.toThrow(/private/i)
    await expect(readFile(join(folder, temp))).rejects.toMatchObject({ code: 'ENOENT' })
  }
  await expect(
    mutations.commitFileExplorerUpload(
      selector,
      relativePath,
      'export.png',
      undefined,
      undefined,
      'local'
    )
  ).rejects.toThrow(/private/i)
  expect(await readFile(join(folder, relativePath), 'utf8')).toBe('original')
})

describe('runtime file authorization for the floating workspace', () => {
  it('authorizes files in a trusted floating cwd', async () => {
    const store = storeWithFloatingCwd(project, [project])
    await expect(resolveRuntimeAuthorizedPath(join(project, 'index.html'), store)).resolves.toBe(
      join(project, 'index.html')
    )
  })

  // #36950 as reported: `orca serve` with the floating cwd at a trusted project under home.
  it('authorizes a file in a trusted cwd spelled from home', async () => {
    const app = join(home, 'projects', 'my-app')
    await mkdir(app, { recursive: true })
    await writeFile(join(app, 'index.html'), 'x')
    const store = storeWithFloatingCwd('~/projects/my-app', [app])
    await expect(resolveRuntimeAuthorizedPath(join(app, 'index.html'), store)).resolves.toBe(
      join(app, 'index.html')
    )
  })

  it('does not authorize an untrusted floating cwd or the home default', async () => {
    await expect(
      resolveRuntimeAuthorizedPath(join(project, 'index.html'), storeWithFloatingCwd(project, []))
    ).rejects.toThrow(/outside allowed directories/)
    for (const cwd of ['', '~']) {
      await expect(
        resolveRuntimeAuthorizedPath(join(home, 'secret.txt'), storeWithFloatingCwd(cwd, []))
      ).rejects.toThrow(/outside allowed directories/)
    }
  })

  it('authorizes an explicitly trusted home, but never a folder above it', async () => {
    for (const cwd of [home, '~']) {
      await expect(
        resolveRuntimeAuthorizedPath(join(home, 'secret.txt'), storeWithFloatingCwd(cwd, [home]))
      ).resolves.toBe(join(home, 'secret.txt'))
    }
    await expect(
      resolveRuntimeAuthorizedPath(join(home, 'secret.txt'), storeWithFloatingCwd(base, [base]))
    ).rejects.toThrow(/outside allowed directories/)
  })

  it('matches a trusted ~ when home itself is reached through a link', async () => {
    const linkedHome = join(base, 'linked-home')
    await symlink(home, linkedHome, process.platform === 'win32' ? 'junction' : 'dir')
    installFakeAppEnvironment({
      getPath: (name) => (name === 'home' ? linkedHome : join(base, 'user-data'))
    })
    const store = storeWithFloatingCwd('~', [home])
    await expect(resolveRuntimeAuthorizedPath(join(home, 'secret.txt'), store)).resolves.toBe(
      join(home, 'secret.txt')
    )
  })

  // Byte-exact names (ext4) let an NFC root be swapped for a link to a distinct NFD-named folder.
  it.skipIf(process.platform !== 'linux')(
    'does not follow a trusted cwd swapped for a link to a Unicode-equivalent folder',
    async () => {
      const approved = join(base, 'caf\u00e9')
      const lookalike = join(base, 'cafe\u0301')
      await mkdir(approved)
      await mkdir(lookalike)
      await writeFile(join(lookalike, 'index.html'), 'x')
      const store = storeWithFloatingCwd(approved, [approved])
      await rm(approved, { recursive: true })
      await symlink(lookalike, approved, 'dir')
      await expect(
        resolveRuntimeAuthorizedPath(join(lookalike, 'index.html'), store)
      ).rejects.toThrow(/outside allowed directories/)
    }
  )

  it('does not follow a trusted cwd that was replaced by a link elsewhere', async () => {
    const elsewhere = join(base, 'elsewhere')
    await rename(project, elsewhere)
    await symlink(elsewhere, project, process.platform === 'win32' ? 'junction' : 'dir')
    const store = storeWithFloatingCwd(project, [project])
    await expect(resolveRuntimeAuthorizedPath(join(project, 'index.html'), store)).rejects.toThrow(
      /outside allowed directories/
    )
  })
})
