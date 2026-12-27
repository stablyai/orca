import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../construction/test-context/runtime-store-partial-fixture'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { PATH_OUTSIDE_ALLOWED_DIRECTORIES } from '../../../shared/file-access/local-file-access'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { RuntimeFileAccess } from './file-access'
import { RuntimeFileMutations } from './file-mutations'
import { RuntimeFileReads } from './file-reads'
import { DOC_PREVIEW_PATH_AUTHORIZATION_ERROR } from '../../../shared/document-preview/doc-preview-file-access'
import type { ResolvedRuntimeFileWorktree } from './file-target'
import { RuntimeFileWatches } from './watch/file-watches'
import type * as WslDrivePath from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import type * as ArtifactIntegrity from '../terminal/artifacts/artifact-integrity'
import type * as ArtifactStat from '../terminal/artifacts/artifact-stat'
import { RuntimeTerminalArtifacts } from '../terminal/artifacts/terminal-artifacts'
import { RuntimeTerminalPathResolver } from '../terminal/terminal-path-resolver'

const syntheticWsl = vi.hoisted(
  (): { alias?: string; mappedPath?: string; failCommittedStat?: boolean } => ({})
)

vi.mock('../../wsl/filesystem/wsl-unc-drive-fs-path', async (importOriginal) => {
  const actual = await importOriginal<typeof WslDrivePath>()
  return {
    ...actual,
    wslUncDriveFsPath: (path: string) =>
      path === syntheticWsl.alias ? 'C:\\notes.txt' : actual.wslUncDriveFsPath(path)
  }
})

vi.mock('../terminal/artifacts/artifact-integrity', async (importOriginal) => {
  const actual = await importOriginal<typeof ArtifactIntegrity>()
  return {
    ...actual,
    resolveTerminalArtifactPaths: (path: string) =>
      path === syntheticWsl.alias
        ? Promise.resolve({ canonicalPath: path, diskPath: syntheticWsl.mappedPath ?? path })
        : actual.resolveTerminalArtifactPaths(path)
  }
})

vi.mock('../terminal/artifacts/artifact-stat', async (importOriginal) => {
  const actual = await importOriginal<typeof ArtifactStat>()
  return {
    ...actual,
    statTerminalArtifactAtDiskPath: async (path: string) => {
      if (syntheticWsl.failCommittedStat) {
        throw new Error('synthetic post-rename stat failure')
      }
      return actual.statTerminalArtifactAtDiskPath(path)
    }
  }
})

let base: string

afterEach(async () => {
  syntheticWsl.alias = undefined
  syntheticWsl.mappedPath = undefined
  syntheticWsl.failCommittedStat = undefined
  await rm(base, { recursive: true, force: true })
})

it('opens the same-host original in the caller workspace only while the host grants it', async () => {
  invalidateAuthorizedRootsCache()
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-cli-open-')))
  installFakeAppEnvironment({ getPath: (name) => join(base, name) })
  const caller = join(base, 'caller')
  const sibling = join(base, 'sibling')
  const allowedRoot = join(base, 'allowed')
  const external = join(allowedRoot, 'external.txt')
  const outside = join(base, 'outside.txt')
  const original = join(sibling, 'report.txt')
  await Promise.all([mkdir(caller), mkdir(sibling), mkdir(allowedRoot)])
  await Promise.all([
    writeFile(original, 'sibling original'),
    writeFile(outside, 'outside roots'),
    writeFile(external, 'external original')
  ])
  const callerWorkspace = storeFolderWorkspace({
    id: 'caller',
    folderPath: caller,
    projectGroupId: 'fixtures'
  })
  const siblingWorkspace = storeFolderWorkspace({
    id: 'sibling',
    folderPath: sibling,
    projectGroupId: 'fixtures'
  })
  let siblingRegistered = true
  const store = partialRuntimeStore({
    getProjects: () => [],
    getProjectGroups: () => [],
    getFolderWorkspaces: () =>
      siblingRegistered ? [callerWorkspace, siblingWorkspace] : [callerWorkspace],
    getSettings: () => ({ workspaceDir: allowedRoot })
  })
  let executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  const resolveTarget = async () => ({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: file opening only needs the workspace id and path.
    worktree: { id: 'folder:caller', path: caller } as ResolvedRuntimeFileWorktree,
    executionHostId
  })
  const opened: unknown[][] = []
  const host = {
    requireStore: () => store,
    resolveRuntimeFileTarget: resolveTarget,
    resolveRuntimeGitTarget: resolveTarget,
    openFile: (...args: unknown[]) => {
      opened.push(args)
    },
    openDiff: async () => undefined
  }
  const artifacts = new RuntimeTerminalArtifacts(host)
  const resolver = new RuntimeTerminalPathResolver(host, artifacts)
  const access = new RuntimeFileAccess(host)
  const resolve = resolver.resolveTerminalPath.bind(resolver)

  await expect(access.openHostFile(resolve, 'folder:caller', original, 'caller')).resolves.toEqual({
    worktree: 'folder:caller',
    relativePath: original,
    absolutePath: original,
    kind: 'text',
    opened: true
  })
  expect(opened).toEqual([
    ['folder:caller', original, original, null, 'caller', undefined, { hostAuthorizedPath: true }]
  ])
  await expect(
    access.openHostFile(resolve, 'folder:caller', external, 'caller')
  ).resolves.toMatchObject({
    worktree: 'folder:caller',
    absolutePath: external,
    opened: true
  })
  await expect(access.openHostFile(resolve, 'folder:caller', outside, 'caller')).rejects.toThrow(
    PATH_OUTSIDE_ALLOWED_DIRECTORIES
  )
  executionHostId = 'ssh:another-host'
  await expect(access.openHostFile(resolve, 'folder:caller', original, 'caller')).rejects.toThrow(
    'outside an SSH workspace'
  )
  executionHostId = LOCAL_EXECUTION_HOST_ID

  const resolved = await resolve(
    'folder:caller',
    original,
    null,
    'paired',
    null,
    false,
    null,
    false,
    true
  )
  expect(resolved.openTarget).toMatchObject({ kind: 'absolute-file', authorizedRoot: true })
  if (resolved.openTarget?.kind !== 'absolute-file') {
    throw new Error('Expected an absolute file grant')
  }
  await expect(
    artifacts.readTerminalArtifactFile(
      'folder:caller',
      resolved.openTarget.grantId,
      original,
      'paired'
    )
  ).resolves.toMatchObject({ content: 'sibling original' })
  const restrictedId = resolved.openTarget.grantId
  await expect(
    artifacts.writeTerminalArtifactFile(
      'folder:caller',
      restrictedId,
      original,
      'allowed edit',
      'paired'
    )
  ).resolves.toEqual({ ok: true })
  syntheticWsl.alias = original
  const resolveAlias = async () => resolved
  await expect(
    access.openHostFile(resolveAlias, 'folder:caller', original, 'caller')
  ).rejects.toThrow('could not verify the Windows drive')
  syntheticWsl.mappedPath = outside
  await expect(
    access.openHostFile(resolveAlias, 'folder:caller', original, 'caller')
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)
  syntheticWsl.mappedPath = external
  await expect(
    access.openHostFile(resolveAlias, 'folder:caller', original, 'caller')
  ).resolves.toMatchObject({
    absolutePath: external
  })
  expect(opened.at(-1)).toEqual([
    'folder:caller',
    external,
    external,
    null,
    'caller',
    undefined,
    { hostAuthorizedPath: true }
  ])
  syntheticWsl.alias = undefined

  syntheticWsl.failCommittedStat = true
  await expect(
    artifacts.writeTerminalArtifactFile(
      'folder:caller',
      restrictedId,
      original,
      'allowed edit',
      'paired'
    )
  ).resolves.toEqual({ ok: true })
  syntheticWsl.failCommittedStat = false
  await expect(
    artifacts.readTerminalArtifactFile('folder:caller', restrictedId, original, 'paired')
  ).rejects.toThrow('terminal_file_grant_expired')

  const retry = await resolve(
    'folder:caller',
    original,
    null,
    'paired',
    null,
    false,
    null,
    false,
    true
  )
  if (retry.openTarget?.kind !== 'absolute-file') {
    throw new Error('Expected a renewed scoped terminal file grant')
  }
  const activeRestrictedId = retry.openTarget.grantId
  // The ordinary grant should remain valid after revocation without testing a stale file identity.
  const ordinary = await resolve('folder:caller', original, null, 'paired')
  if (ordinary.openTarget?.kind !== 'absolute-file') {
    throw new Error('Expected an ordinary terminal file grant')
  }
  siblingRegistered = false
  invalidateAuthorizedRootsCache()
  await expect(
    resolve('folder:caller', original, null, 'paired', null, false, null, false, true)
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)
  await expect(
    artifacts.readTerminalArtifactFile('folder:caller', activeRestrictedId, original, 'paired')
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)
  await expect(
    artifacts.writeTerminalArtifactFile(
      'folder:caller',
      activeRestrictedId,
      original,
      'denied edit',
      'paired'
    )
  ).rejects.toThrow(PATH_OUTSIDE_ALLOWED_DIRECTORIES)
  await expect(readFile(original, 'utf8')).resolves.toBe('allowed edit')
  await expect(
    artifacts.readTerminalArtifactFile(
      'folder:caller',
      ordinary.openTarget.grantId,
      original,
      'paired'
    )
  ).resolves.toMatchObject({ content: 'allowed edit' })
  expect(opened).toHaveLength(3)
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
    await mkdir(join(botHome, 'docs'))
    await symlink('./docs/', join(botHome, 'local-link'))
    await symlink('local-link', join(botHome, 'indirect-link'))
  }

  const store = partialRuntimeStore({
    getProjectGroups: () => [],
    getProjects: () => [],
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
  const hostFor = (id: string, path: string) => {
    const resolveTarget = async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests use only id and path.
      worktree: { id, path } as ResolvedRuntimeFileWorktree,
      executionHostId
    })
    return {
      getRuntimeId: () => 'local',
      requireStore: () => store,
      resolveRuntimeFileTarget: resolveTarget,
      resolveRuntimeGitTarget: resolveTarget,
      openFile: async () => undefined,
      openDiff: async () => undefined
    }
  }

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

  if (process.platform !== 'win32') {
    expect(followed.find((entry) => entry.name === 'local-link')).toMatchObject({
      symlinkTargetName: 'docs'
    })
    expect(followed.find((entry) => entry.name === 'indirect-link')).not.toHaveProperty(
      'symlinkTargetName'
    )
  }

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

it('serves a linked HTML report but keeps unselected Git roots out of its assets', async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-task-preview-')))
  const project = join(base, 'project')
  const task = join(base, 'task')
  const reports = join(project, 'reports')
  await mkdir(join(reports, 'excluded', '.git'), { recursive: true })
  await mkdir(task)
  await writeFile(join(reports, 'index.html'), 'report')
  await writeFile(join(reports, 'style.css'), 'style')
  await writeFile(join(reports, 'excluded', 'style.css'), 'other')
  await symlink(reports, join(task, 'reports'), 'junction')
  await writeFile(
    join(task, '.orca-task-folder.json'),
    JSON.stringify({ id: 'task', taskRootPath: task, linkedRootEntries: ['reports'] })
  )

  const store = partialRuntimeStore({
    getRepoForHost: () => ({
      kind: 'folder',
      id: 'project',
      path: project,
      displayName: 'project',
      badgeColor: '',
      addedAt: 0
    })
  })
  const reads = new RuntimeFileReads({
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preview resolves the task from these fields.
      worktree: {
        id: 'wt',
        repoId: 'project',
        path: task,
        taskFolderRoot: task,
        taskFolderId: 'task'
      } as ResolvedRuntimeFileWorktree,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })
  const preview = (file: string) =>
    reads.readDocPreviewFile('id:wt', file, 'reports/index.html', 'reports', [])
  await expect(preview('reports/index.html')).resolves.toMatchObject({ content: 'report' })
  await expect(preview('reports/style.css')).resolves.toMatchObject({ content: 'style' })
  await expect(preview('reports/excluded/style.css')).rejects.toThrow(
    DOC_PREVIEW_PATH_AUTHORIZATION_ERROR
  )
})
