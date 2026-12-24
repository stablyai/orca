/** A workspace's files on its host; spread into the execution-host routes. */
export const MOBILE_TASK_FILE_RPC_METHODS = [
  'files.createFile',
  'files.list',
  'files.open',
  'files.pathsExist',
  'files.read',
  'files.readChunk',
  'files.readDir',
  'files.readDocPreview',
  'files.readPreview',
  'files.resolveTerminalPath',
  'files.search',
  'files.searchPaths',
  // Upload into a workspace folder (files.upload.staged.v1): bytes stage outside the worktree, the commit never replaces a file.
  'files.uploadBegin',
  'files.saveChunk',
  'files.uploadCommit',
  'files.saveAbort',
  'files.stat',
  'files.writeIfUnchanged',
  // The Files browser's New Folder, Rename, Duplicate and Delete on the workspace's host; no-clobber, and
  // owner-fenced like files.createFile. Gated on files.mobile-explorer-mutations.v1. Delete is permanent.
  'files.copy',
  'files.createDir',
  'files.delete',
  'files.rename'
] as const
export const MOBILE_TASK_FILE_METHODS: ReadonlySet<string> = new Set(MOBILE_TASK_FILE_RPC_METHODS)
