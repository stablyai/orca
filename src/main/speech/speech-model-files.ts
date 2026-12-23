import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { SpeechModelDownloadFile } from '../../shared/speech/speech-types'

/** Whether every listed file is in `modelDir` at its expected size. */
export function hasSpeechModelFiles(
  files: readonly SpeechModelDownloadFile[] | undefined,
  modelDir: string
): boolean {
  if (!files?.length) {
    return false
  }
  return files.every(({ name, sizeBytes }) => {
    try {
      return statSync(join(modelDir, name), { throwIfNoEntry: false })?.size === sizeBytes
    } catch {
      return false
    }
  })
}

export function speechModelStagingPath(stagingDir: string, name: string): string {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new Error(`Invalid model download filename: ${name}`)
  }
  return join(stagingDir, name)
}
