import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { PATH_OUTSIDE_ALLOWED_DIRECTORIES } from '../../../shared/file-access/local-file-access'
import { DOC_PREVIEW_PATH_AUTHORIZATION_ERROR } from '../../../shared/document-preview/doc-preview-file-access'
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

it('previews TaskFolder linked anchor entries and folder companions while keeping root secrets and external symlinks confined', async () => {
  invalidateAuthorizedRootsCache()
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-doc-preview-task-folder-')))
  installFakeAppEnvironment({ getPath: (name) => join(base, name) })

  const anchorRoot = join(base, 'anchor-project')
  const taskRoot = join(base, 'task-folder')
  const companionRoot = join(base, 'shared-companion')
  const outsideRoot = join(base, 'outside-secrets')
  await Promise.all([
    mkdir(join(anchorRoot, 'reports', 'run-1'), { recursive: true }),
    mkdir(join(anchorRoot, 'loose', 'nested'), { recursive: true }),
    mkdir(join(anchorRoot, 'anchor-secrets'), { recursive: true }),
    mkdir(join(anchorRoot, 'git-member', 'docs'), { recursive: true }),
    mkdir(join(taskRoot, 'loose', 'nested'), { recursive: true }),
    mkdir(join(taskRoot, 'mirrored-link'), { recursive: true }),
    mkdir(join(taskRoot, 'git-member', 'docs'), { recursive: true }),
    mkdir(companionRoot, { recursive: true }),
    mkdir(outsideRoot, { recursive: true })
  ])
  await Promise.all([
    writeFile(join(anchorRoot, '.env'), 'SECRET=1'),
    writeFile(join(anchorRoot, 'root.html'), '<h1>root</h1>'),
    writeFile(join(anchorRoot, 'reports', 'run-1', 'index.html'), '<h1>report</h1>'),
    writeFile(join(anchorRoot, 'reports', 'run-1', 'notes.md'), '# Notes'),
    writeFile(join(anchorRoot, 'reports', 'run-1', 'chart.js'), 'export const x = 1'),
    writeFile(join(anchorRoot, 'loose', 'nested', 'index.html'), '<h1>loose</h1>'),
    writeFile(join(anchorRoot, 'loose', 'nested', 'style.css'), 'body{}'),
    writeFile(join(anchorRoot, 'loose', 'nested', 'secret.css'), '/* secret */'),
    writeFile(join(anchorRoot, 'anchor-secrets', 'token.txt'), 'ANCHOR_SECRET'),
    writeFile(join(anchorRoot, 'git-member', 'docs', 'secret.txt'), 'ANCHOR_GIT_SECRET'),
    writeFile(join(taskRoot, 'loose', 'nested', 'local.js'), 'console.log(1)'),
    writeFile(join(taskRoot, 'mirrored-link', 'index.html'), '<h1>local</h1>'),
    writeFile(join(taskRoot, 'git-member', 'docs', 'index.html'), '<h1>member</h1>'),
    writeFile(join(companionRoot, 'guide.html'), '<h1>guide</h1>'),
    writeFile(join(companionRoot, 'guide.css'), 'h1{}'),
    writeFile(join(outsideRoot, 'secret.txt'), 'TOP_SECRET')
  ])

  // Directory junctions work without elevation on Windows; per-file symlinks are POSIX-only (unprivileged Windows hardlinks loose files).
  await symlink(join(anchorRoot, 'reports'), join(taskRoot, 'reports'), 'junction')
  await symlink(companionRoot, join(taskRoot, 'shared'), 'junction')
  await symlink(anchorRoot, join(anchorRoot, 'reports', 'run-1', 'leak-anchor-root'), 'junction')
  await symlink(outsideRoot, join(anchorRoot, 'reports', 'run-1', 'leak-outside-dir'), 'junction')
  await symlink(outsideRoot, join(companionRoot, 'leak-outside-dir'), 'junction')
  await symlink(join(anchorRoot, 'anchor-secrets'), join(anchorRoot, 'mirrored-link'), 'junction')
  await symlink(
    join(anchorRoot, 'anchor-secrets'),
    join(taskRoot, 'mirrored-link', 'leak'),
    'junction'
  )
  await symlink(
    join(anchorRoot, 'git-member', 'docs'),
    join(taskRoot, 'git-member', 'docs', 'leak'),
    'junction'
  )
  if (process.platform !== 'win32') {
    await symlink(join(anchorRoot, 'root.html'), join(taskRoot, 'root.html'), 'file')
    await symlink(join(anchorRoot, '.env'), join(taskRoot, '.env'), 'file')
    await symlink(
      join(anchorRoot, 'loose', 'nested', 'index.html'),
      join(taskRoot, 'loose', 'nested', 'index.html'),
      'file'
    )
    await symlink(
      join(anchorRoot, 'loose', 'nested', 'style.css'),
      join(taskRoot, 'loose', 'nested', 'style.css'),
      'file'
    )
    await symlink(
      join(anchorRoot, 'loose', 'nested', 'secret.css'),
      join(taskRoot, 'loose', 'nested', 'alias.css'),
      'file'
    )
    await symlink(
      join(anchorRoot, 'git-member', 'docs', 'secret.txt'),
      join(taskRoot, 'git-member', 'docs', 'secret.txt'),
      'file'
    )
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveTaskFolderDocPreviewBoundaries reads only id, path, and kind.
  const anchorRepo = {
    id: 'repo-anchor',
    path: anchorRoot,
    kind: 'folder'
  } as Repo
  const store = partialRuntimeStore({
    getRepos: () => [anchorRepo],
    getRepo: (id) => (id === anchorRepo.id ? anchorRepo : undefined)
  })
  const reads = new RuntimeFileReads({
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveDocPreviewTarget reads only id, repoId, path, and taskFolder metadata.
      worktree: {
        id: 'repo-anchor::task',
        repoId: anchorRepo.id,
        path: taskRoot,
        taskFolderRoot: taskRoot,
        taskFolderMembers: [
          {
            memberId: 'm-shared',
            displayName: 'shared',
            kind: 'folder',
            sourcePath: companionRoot,
            checkoutPath: join(taskRoot, 'shared'),
            relativePath: 'shared'
          },
          {
            memberId: 'm-git',
            displayName: 'git-member',
            kind: 'git',
            sourcePath: join(anchorRoot, 'git-member'),
            checkoutPath: join(taskRoot, 'git-member'),
            relativePath: 'git-member'
          }
        ]
      } as ResolvedRuntimeFileWorktree,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })

  // 1. Directory-symlinked anchor report (HTML + Markdown) + sibling asset + chunk read succeed; escapes stay refused.
  expect(
    await reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'reports/run-1/index.html',
      'reports/run-1/index.html',
      'reports/run-1',
      []
    )
  ).toEqual({ content: '<h1>report</h1>', isBinary: false })
  expect(
    await reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'reports/run-1/notes.md',
      'reports/run-1/notes.md',
      'reports/run-1',
      []
    )
  ).toEqual({ content: '# Notes', isBinary: false })
  expect(
    await reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'reports/run-1/chart.js',
      'reports/run-1/index.html',
      'reports/run-1',
      []
    )
  ).toEqual({ content: 'export const x = 1', isBinary: false })
  expect(
    await reads.readDocPreviewChunk(
      'id:repo-anchor::task',
      'reports/run-1/index.html',
      'reports/run-1/index.html',
      'reports/run-1',
      [],
      0,
      15
    )
  ).toMatchObject({
    contentBase64: Buffer.from('<h1>report</h1>').toString('base64'),
    bytesRead: 15,
    eof: true
  })
  await expect(
    reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'reports/run-1/leak-anchor-root/.env',
      'reports/run-1/index.html',
      'reports/run-1',
      []
    )
  ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
  await expect(
    reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'reports/run-1/leak-outside-dir/secret.txt',
      'reports/run-1/index.html',
      'reports/run-1',
      []
    )
  ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)

  if (process.platform !== 'win32') {
    // 2. Per-file linked loose files inside real directories read both linked and local sibling assets.
    expect(
      await reads.readDocPreviewFile(
        'id:repo-anchor::task',
        'loose/nested/index.html',
        'loose/nested/index.html',
        'loose/nested',
        []
      )
    ).toEqual({ content: '<h1>loose</h1>', isBinary: false })
    expect(
      await reads.readDocPreviewFile(
        'id:repo-anchor::task',
        'loose/nested/style.css',
        'loose/nested/index.html',
        'loose/nested',
        []
      )
    ).toEqual({ content: 'body{}', isBinary: false })
    expect(
      await reads.readDocPreviewFile(
        'id:repo-anchor::task',
        'loose/nested/local.js',
        'loose/nested/index.html',
        'loose/nested',
        []
      )
    ).toEqual({ content: 'console.log(1)', isBinary: false })
    await expect(
      reads.readDocPreviewFile(
        'id:repo-anchor::task',
        'loose/nested/alias.css',
        'loose/nested/index.html',
        'loose/nested',
        []
      )
    ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
    await expect(
      reads.readDocPreviewFile(
        'id:repo-anchor::task',
        'git-member/docs/secret.txt',
        'git-member/docs/index.html',
        'git-member/docs',
        ['']
      )
    ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)

    // 3. Root-level linked HTML cannot implicitly read anchor root secrets until explicitly authorized.
    expect(
      await reads.readDocPreviewFile('id:repo-anchor::task', 'root.html', 'root.html', null, [])
    ).toEqual({ content: '<h1>root</h1>', isBinary: false })
    await expect(
      reads.readDocPreviewFile('id:repo-anchor::task', '.env', 'root.html', null, [])
    ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
    expect(
      await reads.readDocPreviewFile('id:repo-anchor::task', '.env', 'root.html', null, [''])
    ).toEqual({ content: 'SECRET=1', isBinary: false })
  }

  // 4. Folder companion symlink reads entry and sibling asset while refusing external escapes.
  expect(
    await reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'shared/guide.html',
      'shared/guide.html',
      'shared',
      []
    )
  ).toEqual({ content: '<h1>guide</h1>', isBinary: false })
  expect(
    await reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'shared/guide.css',
      'shared/guide.html',
      'shared',
      []
    )
  ).toEqual({ content: 'h1{}', isBinary: false })
  await expect(
    reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'shared/leak-outside-dir/secret.txt',
      'shared/guide.html',
      'shared',
      []
    )
  ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)

  // 5. Anchor-side symlinked directories and Git member checkouts are never mirrored.
  await expect(
    reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'mirrored-link/leak/token.txt',
      'mirrored-link/index.html',
      'mirrored-link',
      []
    )
  ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
  await expect(
    reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'git-member/docs/leak/secret.txt',
      'git-member/docs/index.html',
      'git-member/docs',
      ['']
    )
  ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)

  // 6. A previously approved directory swapped for a link into a backing root does not inherit the grant.
  await symlink(companionRoot, join(taskRoot, 'swapped-companion'), 'junction')
  await symlink(join(anchorRoot, 'anchor-secrets'), join(taskRoot, 'swapped-anchor'), 'junction')
  for (const [target, root] of [
    ['swapped-companion/guide.css', 'swapped-companion'],
    ['swapped-anchor/token.txt', 'swapped-anchor']
  ]) {
    await expect(
      reads.readDocPreviewFile('id:repo-anchor::task', target, 'shared/guide.html', null, [root])
    ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
    await expect(
      reads.readDocPreviewFile('id:repo-anchor::task', target, target, root, [])
    ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
  }

  // 7. A target reached through an unregistered link into a companion source is refused even when a granted root covers its bytes.
  await mkdir(join(taskRoot, 'assets'), { recursive: true })
  await symlink(companionRoot, join(taskRoot, 'assets', 'linked'), 'junction')
  await expect(
    reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'assets/linked/guide.css',
      'shared/guide.html',
      'shared',
      ['assets']
    )
  ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)

  // 8. Links inside a backing root stay usable once entered through the TaskFolder link that owns it.
  await symlink(
    join(anchorRoot, 'reports', 'run-1'),
    join(anchorRoot, 'reports', 'latest'),
    'junction'
  )
  expect(
    await reads.readDocPreviewFile(
      'id:repo-anchor::task',
      'reports/latest/chart.js',
      'reports/latest/index.html',
      'reports/latest',
      []
    )
  ).toEqual({ content: 'export const x = 1', isBinary: false })

  // 9. On byte-exact Linux filesystems, canonically equivalent NFC/NFD directories stay distinct.
  if (process.platform === 'linux') {
    const nfcDir = join(anchorRoot, 'caf\u00e9')
    const nfdDir = join(anchorRoot, 'cafe\u0301')
    await Promise.all([mkdir(nfcDir, { recursive: true }), mkdir(nfdDir, { recursive: true })])
    const [nfcStat, nfdStat] = await Promise.all([stat(nfcDir), stat(nfdDir)])
    if (nfcStat.ino !== nfdStat.ino) {
      await Promise.all([
        writeFile(join(nfcDir, 'index.html'), '<h1>nfc</h1>'),
        writeFile(join(nfdDir, 'secret.txt'), 'NFD_SECRET'),
        symlink(nfcDir, join(taskRoot, 'caf\u00e9'), 'dir'),
        symlink(nfdDir, join(nfcDir, 'nfd-leak'), 'dir')
      ])
      expect(
        await reads.readDocPreviewFile(
          'id:repo-anchor::task',
          'caf\u00e9/index.html',
          'caf\u00e9/index.html',
          'caf\u00e9',
          []
        )
      ).toEqual({ content: '<h1>nfc</h1>', isBinary: false })
      await expect(
        reads.readDocPreviewFile(
          'id:repo-anchor::task',
          'caf\u00e9/nfd-leak/secret.txt',
          'caf\u00e9/index.html',
          'caf\u00e9',
          []
        )
      ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
    }
  }
})
