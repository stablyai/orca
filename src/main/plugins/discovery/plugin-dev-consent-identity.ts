import { realpath } from 'node:fs/promises'

/** Why the folder: otherwise approving one dev folder approves any other claiming the same key. */
export async function devFolderConsentIdentity(
  rootDir: string,
  contentIdentity?: string
): Promise<string> {
  const folder = await realpath(rootDir).catch(() => rootDir)
  return `dev-folder:${folder}\0${contentIdentity ?? ''}`
}
