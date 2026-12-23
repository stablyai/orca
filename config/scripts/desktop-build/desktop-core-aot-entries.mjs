import { basename, relative } from 'node:path'
import { resolveOrcaInternalChildName } from '../../../src/shared/runtime/orcad-internal-child.ts'
import darkBuildSwitches from '../../dark-build-switches.cjs'
import {
  ORCAD_CHILD_ENTRY_POINTS,
  orcadChildOutputFilename
} from '../orcad-distribution/server-bundle/orcad-entry-build.mjs'

// The watcher is a Rust process under Bun, and speech stays in its own host.
const NOT_CORE_WORKERS = new Set([
  ORCAD_CHILD_ENTRY_POINTS.watcher,
  ORCAD_CHILD_ENTRY_POINTS.sttWorker
])

/** Every worker thread the shared core starts, minus those the shipped runtime already bundles. */
export function desktopCoreWorkerEntries(alreadyBundled, root) {
  const bundled = new Set(
    alreadyBundled.map((entry) => relative(root, entry).replaceAll('\\', '/'))
  )
  return Object.fromEntries(
    Object.values(ORCAD_CHILD_ENTRY_POINTS)
      .filter(
        (entry) =>
          !bundled.has(entry) &&
          !NOT_CORE_WORKERS.has(entry) &&
          !resolveOrcaInternalChildName(basename(entry))
      )
      .map((entry) => [orcadChildOutputFilename(entry), entry])
  )
}

export function desktopCoreDefineArgs(workerEntries) {
  const workerPaths = Object.fromEntries(
    Object.entries(workerEntries).map(([name, entry]) => [name, entry.replace(/\.ts$/, '.js')])
  )
  const defines = {
    __ORCA_DESKTOP_AOT_CORE_WORKERS__: JSON.stringify(workerPaths),
    'import.meta.env.MODE': JSON.stringify('production'),
    ...darkBuildSwitches.darkBuildDefines()
  }
  return Object.entries(defines).flatMap(([name, value]) => ['--define', `${name}=${value}`])
}
