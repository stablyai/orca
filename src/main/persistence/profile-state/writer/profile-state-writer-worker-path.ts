import { access } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'

function writerPaths(moduleDir: string): string[] {
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(moduleDir),
    'profile-state-writer-worker-entry.js'
  )
  return [entry, join(dirname(entry), '..', 'profile-state-writer-worker-entry.js')]
}

export function resolveProfileStateWriterWorkerPath(moduleDir = __dirname): string {
  const paths = writerPaths(moduleDir)
  return paths.find(existsSync) ?? paths[0]
}

export async function resolveRecoveryWorkerPath(): Promise<string> {
  const [entry, fallback] = writerPaths(__dirname)
  return access(entry).then(
    () => entry,
    () => fallback
  )
}
