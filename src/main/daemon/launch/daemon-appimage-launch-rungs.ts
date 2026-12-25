import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import { resolveTerminalDaemonJitRuntimePath } from './daemon-aot-runtime-relocation'
import type { DaemonChildSpawnOptions } from './daemon-launched-child-spawn'

type LaunchRung = { from: string; options: DaemonChildSpawnOptions }

/** The bundled runtime sits in the window's mount, which goes away with the window; the copy has the same file. */
function bunRuntimeOffMount(runtimePath: string | null, generationRoot: string): string | null {
  const appDir = process.env.APPDIR
  const pathInMount = runtimePath && appDir ? relativePathInsideRoot(appDir, runtimePath) : null
  if (!pathInMount) {
    return runtimePath
  }
  const copiedPath = join(generationRoot, pathInMount)
  return existsSync(copiedPath) ? copiedPath : null
}

/** Ways to start the daemon off the window's own mount, best first. Bun needs the copy too. */
export function appImageLaunchRungs(options: DaemonChildSpawnOptions): LaunchRung[] {
  const { appImage, extractedGeneration } = options
  const bunRuntimePath =
    extractedGeneration &&
    bunRuntimeOffMount(
      resolveTerminalDaemonJitRuntimePath(options.forkEntryPath),
      extractedGeneration.generationRoot
    )
  const rungs: LaunchRung[] = []
  if (extractedGeneration && bunRuntimePath) {
    rungs.push({
      from: 'the Bun runtime in the extracted AppImage copy',
      options: {
        ...options,
        appImage: undefined,
        extractedGeneration: { ...extractedGeneration, bunRuntimePath }
      }
    })
  }
  if (extractedGeneration) {
    rungs.push({
      from: 'the extracted AppImage copy',
      options: { ...options, appImage: undefined }
    })
  }
  if (appImage) {
    rungs.push({ from: 'the AppImage', options: { ...options, extractedGeneration: undefined } })
  }
  return rungs
}
