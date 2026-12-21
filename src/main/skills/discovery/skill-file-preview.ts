import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { DiscoveredSkill, SkillFilePreview } from '../../../shared/skills/discovery/skills'
import { stablePathId } from './skill-discovery-classification'

const MAX_BYTES = 1024 * 1024
const MAX_ENTRIES = 512
const MAX_DEPTH = 16

function safeSegment(name: string): boolean {
  return (
    !!name && name !== '.' && name !== '..' && !/[\\/:\p{Cc}]/u.test(name) && !/[. ]$/.test(name)
  )
}

async function listFiles(
  root: string,
  entry: string
): Promise<{ files: string[]; limited: boolean }> {
  const files = [entry]
  const pending = ['']
  let remaining = MAX_ENTRIES
  let limited = false
  while (pending.length) {
    const folder = pending.pop()!
    const path = join(root, folder)
    if ((await realpath(path)) !== path) {
      continue
    }
    const dir = await opendir(path)
    for await (const item of dir) {
      if (--remaining < 0) {
        return { files, limited: true }
      }
      if (!safeSegment(item.name) || item.name === '.git') {
        continue
      }
      const relative = folder ? `${folder}/${item.name}` : item.name
      if (relative.length > 4096 || relative.split('/').length > MAX_DEPTH) {
        limited = true
      } else if (item.isDirectory()) {
        pending.push(relative)
      } else if (item.isFile() && relative !== entry) {
        files.push(relative)
      }
    }
  }
  return { files: [entry, ...files.slice(1).sort()], limited }
}

async function readText(root: string, relative: string): Promise<string | null> {
  const parts = relative.split('/')
  if (parts.length > MAX_DEPTH || parts.some((part) => !safeSegment(part) || part === '.git')) {
    return null
  }
  const path = join(root, ...parts)
  if ((await realpath(path)) !== path) {
    return null
  }
  const before = await lstat(path)
  if (!before.isFile() || before.size > MAX_BYTES || before.nlink !== 1) {
    return null
  }
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0)
  )
  try {
    // Match the opened file to the checked path even if a parent changed during open.
    const stat = await file.stat()
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.dev !== before.dev ||
      stat.ino !== before.ino ||
      stat.size > MAX_BYTES ||
      (await realpath(path)) !== path
    ) {
      return null
    }
    const data = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset)
      if (!bytesRead) {
        return null
      }
      offset += bytesRead
    }
    return data.includes(0) ? null : new TextDecoder('utf-8', { fatal: true }).decode(data)
  } finally {
    await file.close()
  }
}

export async function previewSkillFile(
  skill: Pick<DiscoveredSkill, 'id' | 'skillFilePath' | 'directoryPath'>,
  relativePath?: string
): Promise<SkillFilePreview> {
  const root = await realpath(skill.directoryPath)
  const entry = basename(skill.skillFilePath)
  if (entry.toLowerCase() !== 'skill.md' || stablePathId(join(root, entry)) !== skill.id) {
    throw new Error('Skill location changed')
  }
  const content = await readText(root, relativePath ?? entry).catch(() => null)
  if (relativePath !== undefined) {
    return { content }
  }
  const listing = await listFiles(root, entry).catch(() => ({ files: [entry], limited: true }))
  return { ...listing, content }
}
