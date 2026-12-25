import { createHash } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import { dirname, posix } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { SCRIPT_NAME } from './polytoken-hooks-json'

export function polytokenProfileFiles(configPath: string) {
  const id = createHash('sha256').update(configPath).digest('hex')
  return { id, script: `polytoken-${id}-hook.sh`, template: `polytoken-${id}-hooks.json` }
}

export const PROFILE_HEADER = '# orca-polytoken-root: '

// Saved settings describe only the current profile. The owned scripts survive restarts and root changes.
export async function localPolytokenProfiles(remove: boolean): Promise<string[]> {
  const legacy = getSharedManagedScriptPath(SCRIPT_NAME)
  const entries = await readdir(dirname(legacy), { withFileTypes: true }).catch(
    (error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return []
      }
      throw error
    }
  )
  const paths: string[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !/^polytoken-[a-f0-9]{64}-hook\.sh$/.test(entry.name)) {
      continue
    }
    const script = getSharedManagedScriptPath(entry.name)
    const text = await readFile(script, 'utf8').catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return ''
      }
      throw error
    })
    const header = text.split('\n', 2)[1]
    if (!header?.startsWith(PROFILE_HEADER)) {
      continue
    }
    const directory = Buffer.from(header.slice(PROFILE_HEADER.length), 'base64url').toString('utf8')
    const path = posix.join(directory, 'hooks.json')
    if (!posix.isAbsolute(directory) || polytokenProfileFiles(path).script !== entry.name) {
      continue
    }
    paths.push(path)
    if (remove) {
      await rm(script, { force: true })
    }
  }
  if (remove) {
    await rm(legacy, { force: true })
  }
  return paths
}
