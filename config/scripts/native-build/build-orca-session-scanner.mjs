import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildRustBinary, parseGlibcFloorArg } from './rust-binary-build.mjs'

const SCANNER_SPEC = {
  crateName: 'orca-session-scanner',
  wrapperScript: 'config/scripts/native-build/build-orca-session-scanner.mjs',
  fallbackLabel: 'Node session scanner'
}

export function buildOrcaSessionScanner(
  output,
  arch = process.arch,
  { platform = process.platform, glibcFloor = 'desktop' } = {}
) {
  if (platform !== 'darwin' && platform !== 'linux') {
    return
  }
  buildRustBinary(SCANNER_SPEC, output, arch, { platform, glibcFloor, optional: false })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildOrcaSessionScanner(
    resolve(
      'native/orca-session-scanner/.build',
      `${process.platform}-${process.arch}`,
      'orca-session-scanner'
    ),
    process.arch,
    { glibcFloor: parseGlibcFloorArg() }
  )
}
