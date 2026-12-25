import { dirname } from 'node:path'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { FileWithMtime } from '../session-scanner-types'

const REPRESENTATIVE_FILE_LIMIT = 3

type FileStamp = Pick<FileWithMtime, 'path' | 'mtimeMs' | 'sizeBytes'>
export type SampleFile = FileStamp & { cwd?: string | null; unreadable?: boolean }
type ProjectDirSample = { cwd: string; files: SampleFile[] }
export const projectDirCwdCache = new BoundedMap<string, ProjectDirSample>({ maxEntries: 2048 })

export function sampleTranscript(files: SampleFile[], file: FileStamp): void {
  if (files.length < REPRESENTATIVE_FILE_LIMIT) {
    files.push(file)
    return
  }
  let oldest = 0
  for (let i = 1; i < files.length; i++) {
    if (files[i].mtimeMs < files[oldest].mtimeMs) {
      oldest = i
    }
  }
  if (file.mtimeMs > files[oldest].mtimeMs) {
    files[oldest] = file
  }
}

// Reuse file observations from the current scan. Only completed walks can replace a cached sample.
export class ClaudeProjectSamples {
  private readonly updates = new Map<ProjectDirSample, SampleFile[]>()

  readonly observe = (file: FileStamp): void => {
    const sample = projectDirCwdCache.peek(dirname(file.path))
    if (!sample) {
      return
    }
    let next = this.updates.get(sample)
    if (!next) {
      next = []
      this.updates.set(sample, next)
    }
    const { path, mtimeMs, sizeBytes } = file
    const known = sample.files.find(
      (f) => f.path === path && f.mtimeMs === mtimeMs && f.sizeBytes === sizeBytes
    )
    sampleTranscript(next, known ?? { path, mtimeMs, sizeBytes })
  }

  commit(): void {
    for (const [sample, files] of this.updates) {
      sample.files = files.sort((left, right) => right.mtimeMs - left.mtimeMs)
    }
  }
}
