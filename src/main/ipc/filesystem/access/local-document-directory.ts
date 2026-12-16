import { realpath } from 'node:fs/promises'
import { parse } from 'node:path'
import { findSymlinkBelowRoot } from '../../../filesystem/local-file-io/filesystem-symlink-ancestor'
import { isDeviceNamespacePath, isNetworkSharePath } from './automatic-load-path-text'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'

export function isLocalDocumentPath(path: string): boolean {
  return !isDeviceNamespacePath(path) && !isNetworkSharePath(path) && !isWslUncPath(path)
}

// Check junctions before resolving a Windows path so a local spelling cannot opt into a share.
export async function localDocumentDirectory(dir: string): Promise<string | null> {
  if (process.platform !== 'win32') {
    return dir
  }
  if (!isLocalDocumentPath(dir) || (await findSymlinkBelowRoot(parse(dir).root, dir, 'first'))) {
    return null
  }
  const canonical = await realpath(dir)
  return isLocalDocumentPath(canonical) ? canonical : null
}

// The watcher child can replay a subscription or rebind after the parent replaced its directory.
export async function isCurrentDocumentDirectory(dir: string): Promise<boolean> {
  try {
    return (await localDocumentDirectory(dir)) === dir
  } catch {
    return false
  }
}
