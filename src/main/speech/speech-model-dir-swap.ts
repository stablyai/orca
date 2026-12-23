import { rm, stat } from 'node:fs/promises'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

function previousSpeechModelDir(modelDir: string): string {
  return `${modelDir}.previous`
}

export async function removeSpeechModelDir(modelDir: string): Promise<void> {
  for (const path of [modelDir, `${modelDir}.partial`, previousSpeechModelDir(modelDir)]) {
    await rm(path, { recursive: true, force: true, maxRetries: 2 })
  }
}

/** Moves the old download aside instead of deleting it, so a failed rename (e.g. a Windows file lock) keeps it. */
export async function swapInSpeechModelDir(stagingDir: string, modelDir: string): Promise<void> {
  const previousDir = previousSpeechModelDir(modelDir)
  // With no modelDir, previousDir is the old copy an interrupted swap left; keep it until the new one is in.
  if (await exists(modelDir)) {
    await rm(previousDir, { recursive: true, force: true })
    await renameFileWithWindowsRetryAsync(modelDir, previousDir)
  }
  try {
    await renameFileWithWindowsRetryAsync(stagingDir, modelDir)
  } catch (error) {
    if (await exists(previousDir)) {
      await renameFileWithWindowsRetryAsync(previousDir, modelDir).catch(
        (restoreError: unknown) => {
          console.error('[speech] Failed to restore the previous model files:', restoreError)
        }
      )
    }
    throw error
  }
  await rm(previousDir, { recursive: true, force: true }).catch(() => undefined)
}
