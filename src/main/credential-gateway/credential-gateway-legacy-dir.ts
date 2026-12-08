import { access, rename } from 'node:fs/promises'
import { join } from 'node:path'

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

/** The gateway's folder under `root`, taking over the one it had before the rename to credential
 *  gateway (same volume, so a rename) when only that one exists. Kept for one release. */
export async function adoptLegacyGatewayDir(
  root: string,
  legacyName: string,
  name: string
): Promise<string> {
  const target = join(root, name)
  const legacy = join(root, legacyName)
  if (!(await exists(target)) && (await exists(legacy))) {
    try {
      await rename(legacy, target)
      console.info(`[credential-gateway] moved ${legacyName}/ to ${name}/`)
    } catch (error) {
      console.warn(`[credential-gateway] could not move ${legacyName}/ to ${name}/`, error)
    }
  }
  return target
}
