import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { isRecord } from '../../../shared/validation/record'
import { lfNormalizedSkillText } from './bundled-skill-classification'
import type { BundledSkillFilesystem } from './bundled-skill-filesystem'

const ORCA_SOURCE = 'stablyai/orca'
const MAX_LOCK_BYTES = 4 * 1024 * 1024

function gitObjectId(type: 'blob' | 'tree', body: Uint8Array): Buffer {
  return createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest()
}

/** The git tree SHA of a skill folder that holds only this SKILL.md, as every published Orca skill does. */
function skillFolderTreeSha(skillBytes: Uint8Array): string {
  const blob = gitObjectId('blob', lfNormalizedSkillText(skillBytes))
  return gitObjectId('tree', Buffer.concat([Buffer.from('100644 SKILL.md\0'), blob])).toString(
    'hex'
  )
}

async function lockedOrcaFolderHash(
  filesystem: BundledSkillFilesystem,
  homeDirectory: string,
  name: string
): Promise<unknown> {
  const bytes = await filesystem.readFile(
    join(homeDirectory, '.agents', '.skill-lock.json'),
    MAX_LOCK_BYTES
  )
  if (!bytes) {
    return null
  }
  try {
    const lock: unknown = JSON.parse(bytes.toString('utf8'))
    const entry = isRecord(lock) && isRecord(lock.skills) ? lock.skills[name] : null
    return isRecord(entry) && entry.source === ORCA_SOURCE ? entry.skillFolderHash : null
  } catch {
    return null
  }
}

/** Whether `npx skills` installed exactly this SKILL.md from Orca's repository. */
export async function isSkillsUpdaterCopy(
  filesystem: BundledSkillFilesystem,
  homeDirectory: string,
  name: string,
  path: string
): Promise<boolean> {
  const locked = await lockedOrcaFolderHash(filesystem, homeDirectory, name)
  if (!locked) {
    return false
  }
  const skillBytes = await filesystem.readFile(join(path, 'SKILL.md'))
  return skillBytes !== null && skillFolderTreeSha(skillBytes) === locked
}
