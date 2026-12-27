import { lstat, realpath, readdir } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import {
  isDocPreviewHtmlPath,
  type DocPreviewFileTarget
} from '../../../shared/document-preview/doc-preview-file-access'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { excludesLooseFiles } from '../workspaces/task-folder/link-loose-files'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeFileExplorerPath } from './file-target'

const MAX_MANIFEST_BYTES = 2 * 1024 * 1024

async function allowedLooseLinks(
  task: string,
  taskId: string,
  project: string,
  paths: string[]
): Promise<boolean> {
  const file = join(task, '.orca-task-folder.json')
  if (!(await lstat(file)).isFile()) {
    return false
  }
  const { buffer } = await readNodeFileWithinLimit(file, MAX_MANIFEST_BYTES, {
    regularFileOnly: true
  })
  const manifest: unknown = JSON.parse(buffer.toString('utf8'))
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('id' in manifest) ||
    manifest.id !== taskId ||
    !('taskRootPath' in manifest) ||
    manifest.taskRootPath !== task ||
    !('linkedRootEntries' in manifest) ||
    !Array.isArray(manifest.linkedRootEntries)
  ) {
    return false
  }

  // The editable manifest can narrow the host's allowed links, never name a source.
  const entries = new Set(manifest.linkedRootEntries)
  const directories = new Set<string>([project])
  for (const filePath of paths) {
    const segments = filePath.split(sep)
    if (
      segments.some((name) =>
        ['.orca', '.git', '.orca-task-folder.json'].includes(name.toLowerCase())
      )
    ) {
      return false
    }
    // Earlier workspaces linked top-level directories. New ones link each loose file.
    const listed = entries.has(segments.join('/'))
    const link = listed ? filePath : segments[0]
    if (
      (!listed && !entries.has(link)) ||
      !(await lstat(join(task, link))).isSymbolicLink() ||
      (await realpath(join(task, link))) !== join(project, link)
    ) {
      return false
    }
    let parent = project
    for (const segment of segments.slice(0, -1)) {
      parent = join(parent, segment)
      directories.add(parent)
    }
  }
  // Check only these ancestors. A full project walk per asset would include unrelated repositories.
  for (const dir of directories) {
    if (excludesLooseFiles(await readdir(dir, { withFileTypes: true }))) {
      return false
    }
  }
  return true
}

export async function isTaskFolderLinkedDocument(
  { worktree, executionHostId }: RuntimeFileExplorerPath,
  store: RuntimeStore,
  request: DocPreviewFileTarget,
  entry: string,
  target: string
): Promise<boolean> {
  const { boundaryPath, entryPath, targetPath, implicitRootPath, authorizedRootPaths } = request
  if (
    !worktree.taskFolderId ||
    worktree.taskFolderRoot !== boundaryPath ||
    !isDocPreviewHtmlPath(entryPath) ||
    !isDocPreviewHtmlPath(entry) ||
    !isDescendantOrEqualExact(entryPath, boundaryPath) ||
    !isDescendantOrEqualExact(targetPath, boundaryPath)
  ) {
    return false
  }

  const members = worktree.taskFolderMembers ?? []
  const owner = members.find((member) => isDescendantOrEqualExact(entryPath, member.checkoutPath))
  if (owner && owner.kind !== 'folder') {
    return false
  }
  const link = owner?.checkoutPath ?? boundaryPath
  if (
    !isDescendantOrEqualExact(link, boundaryPath) ||
    !isDescendantOrEqualExact(targetPath, link) ||
    members.some(
      (member) => member !== owner && isDescendantOrEqualExact(targetPath, member.checkoutPath)
    )
  ) {
    return false
  }
  // Authority to view the task root never grants all of the backing project's files.
  const roots =
    implicitRootPath === dirname(entryPath)
      ? [implicitRootPath, ...authorizedRootPaths]
      : authorizedRootPaths
  if (
    targetPath !== entryPath &&
    !roots.some(
      (root) =>
        relative(boundaryPath, root) !== '' &&
        isDescendantOrEqualExact(root, link) &&
        isDescendantOrEqualExact(targetPath, root)
    )
  ) {
    return false
  }
  const repo = store.getRepoForHost(worktree.repoId, executionHostId)
  const sourcePath = owner?.sourcePath ?? (repo?.kind === 'folder' ? repo.path : undefined)
  if (!sourcePath || !(await lstat(sourcePath)).isDirectory() || !(await lstat(entry)).isFile()) {
    return false
  }
  const source = await realpath(sourcePath)
  const document = relative(link, entryPath)
  const resource = relative(link, targetPath)
  if (join(source, document) !== entry || join(source, resource) !== target) {
    return false
  }
  if (owner) {
    return (await lstat(link)).isSymbolicLink() && (await realpath(link)) === source
  }
  return allowedLooseLinks(
    boundaryPath,
    worktree.taskFolderId,
    source,
    document === resource ? [document] : [document, resource]
  )
}
