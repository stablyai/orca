import { basename, join, relative } from 'node:path'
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

// Started only by the desktop core, so the server's list does not have it.
const DESKTOP_ONLY_WORKERS = ['src/main/imessage/imessage-worker-entry.ts']

/** Bun build inputs for every worker thread the shared core starts beyond those already bundled. */
export function desktopCoreBuildArgs(alreadyBundled, root) {
  const bundled = new Set(
    alreadyBundled.map((entry) => relative(root, entry).replaceAll('\\', '/'))
  )
  const workers = [...Object.values(ORCAD_CHILD_ENTRY_POINTS), ...DESKTOP_ONLY_WORKERS].filter(
    (entry) =>
      !bundled.has(entry) &&
      !NOT_CORE_WORKERS.has(entry) &&
      !resolveOrcaInternalChildName(basename(entry))
  )
  const workerPaths = Object.fromEntries(
    workers.map((entry) => [orcadChildOutputFilename(entry), entry.replace(/\.ts$/, '.js')])
  )
  const defines = {
    __ORCA_DESKTOP_AOT_CORE_WORKERS__: JSON.stringify(workerPaths),
    'import.meta.env.MODE': JSON.stringify('production'),
    ...darkBuildSwitches.reusableBuildDefines()
  }
  return {
    entries: workers.map((entry) => join(root, entry)),
    externalModules: ['@napi-rs/canvas'],
    defines,
    defineArgs: Object.entries(defines).flatMap(([name, value]) => ['--define', `${name}=${value}`])
  }
}
