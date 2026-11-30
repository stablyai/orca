// Callers must launch unwrapped if any wrapper write fails.
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { dirname } from 'node:path'

export type ShellWrapperFile = readonly [path: string, content: string]

export function writeShellWrapperFiles(
  files: readonly ShellWrapperFile[],
  logPrefix: string,
  consequence = 'Shell will launch unwrapped'
): boolean {
  try {
    for (const [path, content] of files) {
      mkdirSync(dirname(path), { recursive: true })
      // Rename keeps concurrent shell reads from seeing truncated wrappers.
      const temporaryPath = `${path}.orca-tmp-${process.pid}`
      try {
        writeFileSync(temporaryPath, content, 'utf8')
        chmodSync(temporaryPath, 0o644)
        renameSync(temporaryPath, path)
      } catch (error) {
        rmSync(temporaryPath, { force: true })
        throw error
      }
    }
    return true
  } catch (error) {
    logWrapperWriteFailure(error, logPrefix, consequence)
    return false
  }
}

/** The same writes off the calling thread's critical path, for callers on Electron main. */
export async function writeShellWrapperFilesAsync(
  files: readonly ShellWrapperFile[],
  logPrefix: string,
  consequence = 'Shell will launch unwrapped'
): Promise<boolean> {
  try {
    for (const [path, content] of files) {
      await fsPromises.mkdir(dirname(path), { recursive: true })
      const temporaryPath = `${path}.orca-tmp-${process.pid}`
      try {
        await fsPromises.writeFile(temporaryPath, content, 'utf8')
        await fsPromises.chmod(temporaryPath, 0o644)
        await fsPromises.rename(temporaryPath, path)
      } catch (error) {
        await fsPromises.rm(temporaryPath, { force: true })
        throw error
      }
    }
    return true
  } catch (error) {
    logWrapperWriteFailure(error, logPrefix, consequence)
    return false
  }
}

function logWrapperWriteFailure(error: unknown, logPrefix: string, consequence: string): void {
  const errorMessage =
    error instanceof Error
      ? `${error.message} (${(error as NodeJS.ErrnoException).code || 'unknown'})`
      : String(error)
  console.error(`${logPrefix} Failed to write shell wrapper files: ${errorMessage}`)
  console.error(`${logPrefix} ${consequence}`)
}
