// Node-side resolution of the Doubao worker adapter module. MAIN-PROCESS ONLY — never import from
// the renderer graph: this module reads the filesystem and process environment.
//
// Resolution order:
//  1. `ORCA_WORKER_ADAPTER_PATH` override — an explicit adapter path, validated strictly:
//     absolute, a `.mjs` file that exists. An invalid override FAILS CLOSED (null), because a
//     launch with a broken adapter would silently drop the task prompt.
//  2. Packaged artifact: the adapter is shipped inside the `out/shared/**` asarUnpack set, so the
//     packaged build finds it at `<resources>/app.asar.unpacked/out/shared/agent-launch/startup/`.
//     The packaged candidate is only used when the file actually exists there.
//  3. Bundle sibling walk (dev checkout / vitest): a bounded upward walk from this module's own
//     location finds `<root>/shared/agent-launch/startup/<module>` — the built `out/main` chunks
//     resolve `out/shared/...`, the `src/main` sources resolve `src/shared/...`.
//
// Returns null when nothing resolves; every `buildAgentStartupPlan` caller on the Node side passes
// this (or a test-controlled path) into `workerAdapterModulePath`, and the shared plan builder
// fails closed without an adapter rather than launching a raw CLI.
import { existsSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DOUBAO_WORKER_ADAPTER_OVERRIDE_ENV = 'ORCA_WORKER_ADAPTER_PATH'
const SHARED_STARTUP_RELATIVE = join('shared', 'agent-launch', 'startup')
const MAX_WALK_UP_LEVELS = 8
// Kept beside the resolver (not imported from the shared catalog) so the renderer graph stays
// free of this Node-only module entirely; the value mirrors TUI_AGENT_CONFIG.doubao.workerAdapter.
const DOUBAO_ADAPTER_MODULE = 'doubao-worker-adapter.mjs'

/** The adapter module file path this environment can actually spawn, or null (fail closed). */
export function resolveDoubaoWorkerAdapterModule(): string | null {
  const adapterModule = DOUBAO_ADAPTER_MODULE
  const override = process.env[DOUBAO_WORKER_ADAPTER_OVERRIDE_ENV]
  if (override !== undefined && override !== '') {
    return validatedAdapterFile(override)
  }
  const packaged = join(
    process.resourcesPath ?? '',
    'app.asar.unpacked',
    'out',
    SHARED_STARTUP_RELATIVE,
    adapterModule
  )
  if (process.resourcesPath && existsSync(packaged)) {
    return validatedAdapterFile(packaged)
  }
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let level = 0; level < MAX_WALK_UP_LEVELS; level += 1) {
    const candidate = join(dir, SHARED_STARTUP_RELATIVE, adapterModule)
    if (existsSync(candidate)) {
      return validatedAdapterFile(candidate)
    }
    const parent = dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  return null
}

/** A path only counts when it is an absolute, existing, real `.mjs` file. */
function validatedAdapterFile(path: string): string | null {
  if (!isAbsolute(path) || !path.endsWith('.mjs')) {
    return null
  }
  try {
    if (!existsSync(path) || !statSync(path).isFile()) {
      return null
    }
  } catch {
    return null
  }
  return path
}
