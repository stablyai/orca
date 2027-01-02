import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isPlainRecord } from '#shared/validation/plain-record'

function isAbsolutePath(value: string): boolean {
  return path.isAbsolute(value) || path.posix.isAbsolute(value) || path.win32.isAbsolute(value)
}

/** Read the checkout roots recorded by a multi-repo TaskFolder. */
export async function readTaskFolderMemberRepoPaths(taskRoot: string): Promise<string[]> {
  try {
    const manifest = JSON.parse(
      await readFile(path.join(taskRoot, '.orca-task-folder.json'), 'utf8')
    )
    return taskFolderMemberRepoPaths(manifest)
  } catch {
    return []
  }
}

/** Parse member paths for callers that read a TaskFolder manifest on another host. */
export function taskFolderMemberRepoPaths(manifest: unknown): string[] {
  const members = isPlainRecord(manifest) && Array.isArray(manifest.members) ? manifest.members : []
  const paths = new Set<string>()
  for (const member of members) {
    if (
      isPlainRecord(member) &&
      (member.kind === 'git' || member.kind === 'folder') &&
      typeof member.checkoutPath === 'string' &&
      isAbsolutePath(member.checkoutPath)
    ) {
      paths.add(member.checkoutPath)
    }
  }
  return [...paths]
}
