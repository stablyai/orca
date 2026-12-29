import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { isBunCompiledExecutable, resolveOrcadInstallRoot } from '../host-runtime/orcad-app-paths'
import {
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_VERSION_FILENAME,
  orcadNodeRuntimeRelativePath
} from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadStandaloneExecutable } from '#shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import {
  nodeRuntimeAsset,
  nodeRuntimeAssetVersion,
  type NodeRuntimeAsset
} from '#shared/node-runtime/node-runtime-pin'

export class OrcadBundledRuntimeError extends Error {}

type BundledRuntime = {
  runtime: string
  /** Undefined for the standalone Bun executable, which pins no Node build. */
  asset: NodeRuntimeAsset | undefined
}

/** Null for unpackaged entries; reject torn/foreign runtime references in packaged slots. Keep in step with launcher.cjs. */
function resolveBundledRuntime(directory: string): BundledRuntime | null {
  const markerPath = join(directory, ORCAD_NODE_RUNTIME_MARKER_FILENAME)
  const targetPath = join(directory, ORCAD_SERVER_TARGET_FILENAME)
  const hasMarker = existsSync(markerPath)
  const hasTarget = existsSync(targetPath)
  if (!hasMarker && isBunCompiledExecutable()) {
    return {
      runtime: join(directory, orcadStandaloneExecutable(process.platform)),
      asset: undefined
    }
  }
  if (!hasMarker && !hasTarget && !existsSync(join(directory, ORCAD_VERSION_FILENAME))) {
    return null
  }
  if (!hasTarget) {
    throw new OrcadBundledRuntimeError('The bundled Orca runtime target is missing')
  }
  if (!hasMarker) {
    throw new OrcadBundledRuntimeError('The bundled Orca runtime reference is missing')
  }
  const target = readFileSync(targetPath, 'utf8').trim()
  // Compat targets use the same Node version built for older glibc.
  const asset = nodeRuntimeAsset(target)
  if (!asset) {
    throw new OrcadBundledRuntimeError(`The bundled Orca runtime target is invalid: ${target}`)
  }
  const executableSha256 = readFileSync(markerPath, 'utf8').trim()
  // Validate the exact runtime pin: this marker becomes a path segment.
  if (executableSha256 !== asset.executableSha256) {
    throw new OrcadBundledRuntimeError(
      `The bundled Orca runtime reference does not name Node ${nodeRuntimeAssetVersion(asset)}`
    )
  }
  const runtime = join(directory, ...orcadNodeRuntimeRelativePath(target, executableSha256))
  if (!existsSync(runtime)) {
    throw new OrcadBundledRuntimeError('The bundled Orca runtime is missing')
  }
  return { runtime, asset }
}

export function resolveBundledOrcadRuntime(directory: string): string | null {
  return resolveBundledRuntime(directory)?.runtime ?? null
}

export function resolveBundledOrcadSlot(script = process.argv[1]): string {
  return resolveOrcadInstallRoot(
    isBunCompiledExecutable(script) ? script : script && realpathSync(script)
  )
}

export function isRunningAsBundledOrcadRuntime(directory: string): boolean {
  const runtime = resolveBundledOrcadRuntime(directory)
  return runtime !== null && realpathSync(process.execPath) === realpathSync(runtime)
}

/** Reject substituted runtimes before opening profile state. */
export function assertOrcadServerRuntime(): void {
  if (isBunCompiledExecutable()) {
    return
  }
  // Older node:sqlite builds truncate operation keys at the first NUL (nodejs/node#61954).
  const [major, minor] = process.versions.node.split('.').map(Number)
  const supported = (major === 24 && minor >= 16) || (major === 26 && minor >= 1) || major > 26
  if (!supported) {
    throw new OrcadBundledRuntimeError(
      `The Orca server cannot use Node.js ${process.versions.node}. Use Node.js 24.16 or later in the 24.x line, or Node.js 26.1 or newer.`
    )
  }
  const directory = resolveBundledOrcadSlot()
  const bundled = resolveBundledRuntime(directory)
  if (bundled && !isRunningAsBundledOrcadRuntime(directory)) {
    throw new OrcadBundledRuntimeError('Start the Orca server with its bundled Node.js runtime')
  }
  // The slot's own target decides which Node build is pinned; a target may pin a newer build of the pin's line.
  const pinned = bundled?.asset
  if (pinned && process.versions.node !== nodeRuntimeAssetVersion(pinned)) {
    throw new OrcadBundledRuntimeError(
      `The bundled Orca runtime must be Node ${nodeRuntimeAssetVersion(pinned)}`
    )
  }
}
