import { join } from 'node:path'
import type { CodexStateDbPath } from './foreign-sqlite-reader-protocol'

export function codexStatePaths(directory: string, entries: string[]) {
  const paths: CodexStateDbPath[] = []
  for (const name of entries) {
    const match = /^state_(\d+)\.sqlite$/.exec(name)
    if (match) {
      paths.push({ version: Number(match[1]), path: join(directory, name) })
    }
  }
  return paths
}
