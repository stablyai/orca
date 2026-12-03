// Callers must launch unwrapped if any wrapper write fails.
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type ShellWrapperFile = readonly [path: string, content: string]

function logShellWrapperWriteFailure(error: unknown, logPrefix: string, consequence: string): void {
  const errorMessage =
    error instanceof Error
      ? `${error.message} (${(error as NodeJS.ErrnoException).code || 'unknown'})`
      : String(error)
  console.error(`${logPrefix} Failed to write shell wrapper files: ${errorMessage}`)
  console.error(`${logPrefix} ${consequence}`)
}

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
    logShellWrapperWriteFailure(error, logPrefix, consequence)
    return false
  }
}

export async function writeShellWrapperFilesAsync(
  files: readonly ShellWrapperFile[],
  logPrefix: string,
  consequence = 'Shell will launch unwrapped'
): Promise<boolean> {
  try {
    for (const [path, content] of files) {
      await mkdir(dirname(path), { recursive: true })
      // Unique per call: concurrent async writers in one process must not share a temporary file.
      const temporaryPath = `${path}.orca-tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
      try {
        await writeFile(temporaryPath, content, 'utf8')
        await chmod(temporaryPath, 0o644)
        await rename(temporaryPath, path)
      } catch (error) {
        // Report the write error, not a cleanup failure.
        await rm(temporaryPath, { force: true }).catch(() => {})
        throw error
      }
    }
    return true
  } catch (error) {
    logShellWrapperWriteFailure(error, logPrefix, consequence)
    return false
  }
}
