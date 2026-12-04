import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildRustBinary, rustBinaryFingerprint } from './rust-binary-build.mjs'

const SIDECAR_SPEC = {
  crateName: 'orca-sidecar',
  wrapperScript: 'config/scripts/native-build/build-orca-sidecar.mjs',
  fallbackLabel: 'Node watcher'
}

export function orcaSidecarFingerprint(root, platform, arch, targetTriple = 'host') {
  return rustBinaryFingerprint(SIDECAR_SPEC, root, platform, arch, targetTriple)
}

export function buildOrcaSidecar(
  output,
  arch = process.arch,
  { platform = process.platform, optional = false } = {}
) {
  return buildRustBinary(SIDECAR_SPEC, output, arch, { platform, optional })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const binName = process.platform === 'win32' ? 'orca-sidecar.exe' : 'orca-sidecar'
  buildOrcaSidecar(
    resolve('native/orca-sidecar/.build', `${process.platform}-${process.arch}`, binName)
  )
}
