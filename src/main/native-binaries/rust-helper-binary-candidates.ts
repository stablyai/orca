import { dirname, join } from 'node:path'
import {
  resolveDevCheckoutRoot,
  resolveEntryScriptDir,
  type WorkerEntryLayout
} from '../worker-threads/worker-thread-entry-path'

/** Where a bundled Rust helper (`native/<crate>`) may live, most specific first. */
export function rustHelperBinaryCandidates(crateName: string, layout: WorkerEntryLayout): string[] {
  const binName = process.platform === 'win32' ? `${crateName}.exe` : crateName
  const execDir = dirname(process.execPath)
  // Electron's argv[1] is a user argument, not a script: only plain-Node hosts (topod) get a script dir.
  const scriptDir = resolveEntryScriptDir()
  // Never resolve relative to process.cwd(): a cloned repo could plant native/<crate>/... and run at startup.
  const checkoutRoot = resolveDevCheckoutRoot(layout)
  const devCandidates = checkoutRoot
    ? [
        join(
          checkoutRoot,
          `native/${crateName}/.build`,
          `${process.platform}-${process.arch}`,
          binName
        ),
        join(checkoutRoot, `native/${crateName}/target/release`, binName)
      ]
    : []
  return [
    ...(layout.resourcesPath ? [join(layout.resourcesPath, 'bin', binName)] : []),
    ...(scriptDir ? [join(scriptDir, 'bin', binName), join(scriptDir, binName)] : []),
    join(execDir, 'bin', binName),
    join(execDir, binName),
    ...devCandidates
  ]
}
