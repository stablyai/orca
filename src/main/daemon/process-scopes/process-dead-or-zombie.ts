import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function isProcessDeadOrZombie(pid: number, procRoot = '/proc'): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return true
  }
  try {
    const stat = await readFile(join(procRoot, String(pid), 'stat'), 'utf8')
    const tail = stat.slice(stat.lastIndexOf(')') + 1).trimStart()
    return stat.includes(')') && tail.startsWith('Z')
  } catch {
    return true
  }
}
