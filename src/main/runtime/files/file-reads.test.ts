import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { PATH_OUTSIDE_ALLOWED_DIRECTORIES } from '../../../shared/file-access/local-file-access'
import {
  DOC_PREVIEW_PATH_AUTHORIZATION_ERROR,
  openAuthorizedDocPreviewTarget
} from '../../../shared/document-preview/doc-preview-file-access'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { RuntimeFileAccess } from './file-access'
import { RuntimeFileMutations } from './file-mutations'
import { RuntimeFileReads } from './file-reads'
import type { ResolvedRuntimeFileWorktree } from './file-target'
import { RuntimeFileWatches } from './watch/file-watches'

let base: string

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')('rejects a FIFO without waiting for a writer', async () => {
  invalidateAuthorizedRootsCache()
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-runtime-fifo-')))
  const root = join(base, 'project')
  await mkdir(root)
  installFakeAppEnvironment({ getPath: (name) => join(base, name) })
  execFileSync('mkfifo', [join(root, 'events.log')])
  const store = partialRuntimeStore({
    getSettings: () => ({ floatingTerminalCwd: root, floatingTerminalTrustedCwds: [root] })
  })
  const reads = new RuntimeFileReads({
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads use only the worktree id and path.
      worktree: { id: 'wt', path: root } as ResolvedRuntimeFileWorktree,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })

  await expect(reads.readMobileFile('id:wt', 'events.log')).rejects.toThrow('Not a regular file')
  await expect(reads.readFileExplorerPreview('id:wt', 'events.log')).rejects.toThrow(
    'Expected a regular file'
  )
})

it('reads and lists through a symlinked folder in a registered folder workspace while keeping writes and floating links confined', async () => {
  invalidateAuthorizedRootsCache()
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-runtime-symlink-')))
  installFakeAppEnvironment({ getPath: (name) => join(base, name) })

  const botHome = join(base, 'bot-home')
  const floatingRoot = join(base, 'floating-home')
  const externalDir = join(base, 'external-docs')
  await Promise.all([
    mkdir(botHome),
    mkdir(floatingRoot),
    mkdir(join(externalDir, 'nested'), { recursive: true })
  ])
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  await Promise.all([
    writeFile(join(externalDir, 'resume.md'), '# External Resume'),
    writeFile(join(externalDir, 'nested', 'notes.md'), '# Nested'),
    writeFile(join(externalDir, 'photo.png'), pngHeader)
  ])
  await symlink(externalDir, join(botHome, 'linked-dir'), 'junction')
  await symlink(externalDir, join(floatingRoot, 'linked-dir'), 'junction')
  if (process.platform !== 'win32') {
    await symlink(join(base, 'does-not-exist'), join(botHome, 'broken-link'))
    await symlink('loop-link', join(botHome, 'loop-link'))
  }

  const store = partialRuntimeStore({
    getFolderWorkspaces: () => [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: allowed-root authorization reads only folderPath, projectGroupId, and host fields.
      { id: 'folder:bot', folderPath: botHome, projectGroupId: 'bots' } as FolderWorkspace
    ],
    getSettings: () => ({
      followSymlinkedDirectories: false,
      floatingTerminalCwd: floatingRoot,
      floatingTerminalTrustedCwds: [floatingRoot]
    })
  })
  const executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  const hostFor = (id: string, path: string) => ({
    getRuntimeId: () => 'local',
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests use only id and path.
      worktree: { id, path } as ResolvedRuntimeFileWorktree,
      executionHostId
    }),
    openFile: async () => undefined,
    openDiff: async () => undefined
  })

  const botHost = hostFor('folder:bot', botHome)
  const watches = new RuntimeFileWatches(botHost)
  const access = new RuntimeFileAccess(botHost)
  const reads = new RuntimeFileReads(botHost)
  const mutations = new RuntimeFileMutations(botHost)

  const allowLinks = { allowProjectFolderLinks: true }

  // Default (allowProjectFolderLinks omitted/false, used as the bot-share teammate backstop) stays strictly confined.
  await expect(access.statRuntimeFile('id:folder:bot', 'linked-dir')).rejects.toThrow(
    PATH_OUTSIDE_ALLOWED_DIRECTORIES
  )
  await expect(watches.readFileExplorerDir('id:folder:bot', 'linked-dir')).rejects.toThrow(
    PATH_OUTSIDE_ALLOWED_DIRECTORIES
  )
  await expect(reads.readMobileFile('id:folder:bot', 'linked-dir/resume.md')).rejects.toThrow(
    PATH_OUTSIDE_ALLOWED_DIRECTORIES
  )
  await expect(
    reads.readFileExplorerPreview('id:folder:bot', 'linked-dir/photo.png')
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)
  await expect(
    reads.readFileExplorerChunk('id:folder:bot', 'linked-dir/resume.md', 0, 10)
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)

  // With followSymlinks enabled, external folder symlinks in a registered root classify as directories.
  const followed = await watches.readFileExplorerDir('id:folder:bot', '', {
    followSymlinks: true,
    ...allowLinks
  })
  expect(followed.find((entry) => entry.name === 'linked-dir')).toEqual({
    name: 'linked-dir',
    isDirectory: true,
    isSymlink: true
  })

  // Stat, directory listing, nested listing, text read, image preview, and chunk read all follow the link.
  expect(
    (await access.statRuntimeFile('id:folder:bot', 'linked-dir', allowLinks)).isDirectory
  ).toBe(true)
  expect(
    (await watches.readFileExplorerDir('id:folder:bot', 'linked-dir', allowLinks)).map(
      (e) => e.name
    )
  ).toEqual(['nested', 'photo.png', 'resume.md'])
  expect(
    (await watches.readFileExplorerDir('id:folder:bot', 'linked-dir/nested', allowLinks)).map(
      (e) => e.name
    )
  ).toEqual(['notes.md'])
  expect(
    (await reads.readMobileFile('id:folder:bot', 'linked-dir/resume.md', allowLinks)).content
  ).toBe('# External Resume')
  expect(
    await reads.readFileExplorerPreview(
      'id:folder:bot',
      'linked-dir/photo.png',
      undefined,
      allowLinks
    )
  ).toEqual({
    content: pngHeader.toString('base64'),
    isBinary: true,
    isImage: true,
    mimeType: 'image/png'
  })
  expect(
    await reads.readFileExplorerChunk('id:folder:bot', 'linked-dir/resume.md', 0, 10, allowLinks)
  ).toMatchObject({
    contentBase64: Buffer.from('# External').toString('base64'),
    bytesRead: 10,
    eof: false,
    size: 17
  })

  if (process.platform !== 'win32') {
    await expect(
      access.statRuntimeFile('id:folder:bot', 'broken-link', allowLinks)
    ).rejects.toThrow(/ENOENT/)
    await expect(access.statRuntimeFile('id:folder:bot', 'loop-link', allowLinks)).rejects.toThrow(
      /ELOOP/
    )
  }

  // Mutations through an outside symlink stay refused.
  await expect(
    mutations.writeFileExplorerFile(
      'id:folder:bot',
      'linked-dir/resume.md',
      'overwrite',
      undefined,
      undefined,
      LOCAL_EXECUTION_HOST_ID
    )
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)

  // Floating workspace links stay refused even with allowProjectFolderLinks.
  const floatingHost = hostFor('floating', floatingRoot)
  await expect(
    new RuntimeFileAccess(floatingHost).statRuntimeFile('id:floating', 'linked-dir', allowLinks)
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)
  await expect(
    new RuntimeFileWatches(floatingHost).readFileExplorerDir(
      'id:floating',
      'linked-dir',
      allowLinks
    )
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)
  await expect(
    new RuntimeFileReads(floatingHost).readMobileFile(
      'id:floating',
      'linked-dir/resume.md',
      allowLinks
    )
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)
})

it.each([
  ['beside the project', 'task'],
  ['inside the project', 'project/.orca/worktrees/task']
])(
  'previews HTML that a TaskFolder %s links in, without exposing the rest of the project',
  async (_placement, taskPath) => {
    invalidateAuthorizedRootsCache()
    base = await realpath(await mkdtemp(join(tmpdir(), 'orca-doc-preview-linked-')))
    installFakeAppEnvironment({ getPath: (name) => join(base, name) })
    const project = join(base, 'project')
    const companion = join(base, 'companion')
    const theme = join(base, 'theme')
    const outside = join(base, 'outside')
    const task = join(base, ...taskPath.split('/'))
    const write = async (path: string): Promise<void> => {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, path.slice(base.length))
    }
    for (const file of [
      '.env',
      'page.html',
      'reports/run/index.html',
      'reports/run/chart.js',
      'reports/data.json',
      'secrets/index.html',
      'secrets/token',
      'loose/doc/index.html',
      'loose/doc/style.css',
      'loose/doc/other.css',
      'loose/data.json',
      'mixed/style.css',
      'aliased/index.html',
      'decoy/token',
      'bundle.html/data.json'
    ]) {
      await write(join(project, file))
    }
    await write(join(companion, 'guide.html'))
    await write(join(companion, 'guide.css'))
    await write(join(theme, 'theme.css'))
    await write(join(theme, 'moved.html'))
    await write(join(theme, 'private', 'moved.html'))
    await write(join(theme, 'private', 'token'))
    await write(join(outside, 'secret'))
    await write(join(outside, 'page.html'))
    await write(join(task, 'loose', 'doc', 'local.js'))
    await write(join(task, 'mixed', 'local.html'))
    await mkdir(join(task, 'assets'))

    // Junctions need no elevation on Windows; file symlinks do.
    const linkFolder = (from: string, to: string): Promise<void> => symlink(from, to, 'junction')
    await linkFolder(join(project, 'reports'), join(task, 'reports'))
    await linkFolder(companion, join(task, 'shared'))
    await linkFolder(theme, join(task, 'theme'))
    await linkFolder(join(theme, 'private'), join(task, 'swapped-theme'))
    await linkFolder(join(project, 'reports', 'run'), join(project, 'reports', 'latest'))
    await linkFolder(project, join(project, 'reports', 'run', 'up'))
    await linkFolder(outside, join(project, 'reports', 'run', 'out'))
    await linkFolder(join(project, 'secrets'), join(task, 'swapped'))
    await linkFolder(companion, join(task, 'assets', 'unregistered'))
    await linkFolder(join(project, 'decoy'), join(task, 'aliased'))
    await linkFolder(join(project, 'decoy'), join(task, 'decoy'))
    await linkFolder(companion, join(base, 'companion-alias'))
    await linkFolder(companion, join(task, 'companion-alias'))
    await linkFolder(join(project, 'bundle.html'), join(task, 'bundle.html'))
    const fileLinks = process.platform !== 'win32'
    if (fileLinks) {
      for (const file of [
        '.env',
        'page.html',
        'loose/doc/index.html',
        'loose/doc/style.css',
        'loose/data.json',
        'mixed/style.css'
      ]) {
        await symlink(join(project, file), join(task, file), 'file')
      }
      await symlink(join(project, 'loose/doc/other.css'), join(task, 'loose/doc/alias.css'), 'file')
      await symlink(join(project, '.env'), join(project, 'reports/run/env.html'), 'file')
      await symlink(join(project, 'aliased/index.html'), join(project, 'decoy/index.html'), 'file')
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: linked-root lookup reads only these fields.
    const repos = [
      { id: 'repo', path: outside, kind: 'folder', executionHostId: 'ssh:twin' },
      { id: 'repo', path: project, kind: 'folder' }
    ] as Repo[]
    const reads = new RuntimeFileReads({
      requireStore: () => partialRuntimeStore({ getRepos: () => repos, getRepo: () => repos[0] }),
      resolveRuntimeFileTarget: async () => ({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preview target resolution reads only these fields.
        worktree: {
          id: 'repo::task',
          repoId: 'repo',
          path: task,
          taskFolderRoot: task,
          taskFolderMembers: [
            { kind: 'folder', sourcePath: companion, checkoutPath: join(task, 'shared') },
            { kind: 'folder', sourcePath: theme, checkoutPath: join(task, 'theme') },
            { kind: 'folder', sourcePath: theme, checkoutPath: join(task, 'swapped-theme') }
          ]
        } as ResolvedRuntimeFileWorktree,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    })
    const preview = async (
      entry: string,
      target: string,
      approved: string[] = []
    ): Promise<string> => {
      const folder = dirname(entry)
      try {
        const file = await reads.readDocPreviewFile(
          'id:repo::task',
          target,
          entry,
          folder === '.' ? null : folder,
          approved
        )
        return file.content.replaceAll('\\', '/')
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }
    const denied = DOC_PREVIEW_PATH_AUTHORIZATION_ERROR

    const report = 'reports/run/index.html'
    expect(await preview(report, report)).toBe('/project/reports/run/index.html')
    expect(await preview(report, 'reports/run/chart.js')).toBe('/project/reports/run/chart.js')
    expect(await preview('reports/latest/index.html', 'reports/latest/chart.js')).toBe(
      '/project/reports/run/chart.js'
    )
    expect(await preview(report, 'reports/data.json')).toBe(denied)
    expect(await preview(report, 'reports/data.json', ['reports'])).toBe(
      '/project/reports/data.json'
    )
    expect(await preview('shared/guide.html', 'shared/guide.css')).toBe('/companion/guide.css')
    expect(await preview('shared/guide.html', 'theme/theme.css')).toBe(denied)
    expect(await preview('shared/guide.html', 'theme/theme.css', ['theme'])).toBe(
      '/theme/theme.css'
    )

    expect(await preview(report, 'reports/run/up/.env', [''])).toBe(denied)
    expect(await preview(report, 'reports/run/out/secret', [''])).toBe(denied)
    expect(await preview(report, 'reports/run/out/secret', ['reports/run/out'])).toBe(denied)
    expect(await preview('reports/run/out/page.html', 'reports/run/out/page.html')).toBe(denied)
    expect(await preview(report, 'swapped/token', ['swapped'])).toBe(denied)
    expect(await preview('mixed/local.html', 'swapped/token', ['swapped'])).toBe(denied)
    // A link pointed at another folder that has a document of the same name.
    expect(await preview('swapped/index.html', 'swapped/index.html')).toBe(denied)
    expect(await preview('swapped/index.html', 'swapped/token')).toBe(denied)
    expect(await preview('swapped-theme/moved.html', 'swapped-theme/token')).toBe(denied)
    expect(await preview('shared/guide.html', 'assets/unregistered/guide.css', ['assets'])).toBe(
      denied
    )
    // Relative to the companion's link this climbs to a sibling alias of its source, which was never registered.
    expect(await preview('companion-alias/guide.html', 'companion-alias/guide.css')).toBe(denied)
    // Terminal previews send an approved folder as the entry; a folder named like a document is not one.
    expect(await preview('bundle.html', 'bundle.html/data.json', ['bundle.html'])).toBe(denied)

    if (fileLinks) {
      const loose = 'loose/doc/index.html'
      expect(await preview(loose, loose)).toBe('/project/loose/doc/index.html')
      expect(await preview(loose, 'loose/doc/style.css')).toBe('/project/loose/doc/style.css')
      expect(await preview(loose, 'loose/doc/local.js')).toMatch(/task\/loose\/doc\/local\.js$/)
      expect(await preview(loose, 'loose/data.json')).toBe(denied)
      expect(await preview(loose, 'loose/data.json', ['loose'])).toBe('/project/loose/data.json')
      expect(await preview(loose, 'loose/doc/alias.css')).toBe(denied)
      expect(await preview('mixed/local.html', 'mixed/style.css')).toBe(denied)

      expect(await preview('page.html', 'page.html')).toBe('/project/page.html')
      expect(await preview('page.html', '.env', [''])).toBe(denied)
      // Terminal previews with only the workspace approved send each resource as its own entry.
      expect(await preview('.env', '.env', [''])).toBe(denied)
      expect(await preview('reports/run/env.html', 'reports/run/env.html')).toBe(denied)
      // The swapped-in folder links back to the registered document, so only the folder check can refuse it.
      expect(await preview('aliased/index.html', 'aliased/token')).toBe(denied)
      // Through its own link, a document that is itself a link still loads files from the linked folder.
      expect(await preview('decoy/index.html', 'decoy/token')).toBe('/project/decoy/token')
    }
  }
)

it.runIf(process.platform === 'linux')(
  'keeps canonically equivalent NFC and NFD folders apart in linked previews',
  async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), 'orca-doc-preview-unicode-')))
    const project = join(base, 'project')
    const task = join(base, 'task')
    const nfc = join(project, 'caf\u00e9')
    const nfd = join(project, 'cafe\u0301')
    await Promise.all([nfc, nfd, task].map((path) => mkdir(path, { recursive: true })))
    await writeFile(join(nfc, 'index.html'), 'page')
    await writeFile(join(nfd, 'secret.txt'), 'secret')
    const linked = join(task, 'caf\u00e9')
    await symlink(nfc, linked)
    await symlink(nfd, join(nfc, 'leak'))
    const open = (targetPath: string): ReturnType<typeof openAuthorizedDocPreviewTarget> =>
      openAuthorizedDocPreviewTarget({
        boundaryPath: task,
        linkedProjectPath: project,
        entryPath: join(linked, 'index.html'),
        implicitRootPath: linked,
        authorizedRootPaths: [],
        targetPath
      })
    await (await open(join(linked, 'index.html'))).handle.close()
    await expect(open(join(linked, 'leak', 'secret.txt'))).rejects.toThrow(
      DOC_PREVIEW_PATH_AUTHORIZATION_ERROR
    )
  }
)
