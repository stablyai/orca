import { resolveTerminalDaemonJitRuntimePath } from './daemon-aot-runtime-relocation'
import type { DaemonChildSpawnOptions } from './daemon-launched-child-spawn'

type LaunchRung = { from: string; options: DaemonChildSpawnOptions }

/** Ways to start the daemon off the window's own mount, best first. The JIT one needs the copy too. */
export function appImageLaunchRungs(options: DaemonChildSpawnOptions): LaunchRung[] {
  const { appImage, extractedGeneration } = options
  const jitRuntimePath = resolveTerminalDaemonJitRuntimePath(options.forkEntryPath)
  const rungs: LaunchRung[] = []
  if (extractedGeneration && jitRuntimePath) {
    rungs.push({
      from: 'the JIT runtime with the extracted AppImage copy',
      options: {
        ...options,
        appImage: undefined,
        extractedGeneration: { ...extractedGeneration, jitRuntimePath }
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
