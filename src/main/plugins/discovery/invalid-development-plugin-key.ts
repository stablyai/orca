import { createHash } from 'node:crypto'

/** Why a hash of the folder: the key survives refreshes and list order without revealing the
 *  folder's private path to clients. */
export function invalidDevelopmentPluginKey(rootDir: string): string {
  const folderHash = createHash('sha256').update(rootDir).digest('hex').slice(0, 12)
  return `invalid-development-plugin-${folderHash}`
}
