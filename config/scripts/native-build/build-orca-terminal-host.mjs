import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildRustBinary, parseGlibcFloorArg, rustBinaryFingerprint } from './rust-binary-build.mjs'

const TERMINAL_HOST_SPEC = {
  crateName: 'orca-terminal-host',
  wrapperScript: 'config/scripts/native-build/build-orca-terminal-host.mjs',
  fallbackLabel: 'Node daemon'
}

export function orcaTerminalHostFingerprint(
  root,
  platform,
  arch,
  targetTriple = 'host',
  glibcFloor = 'desktop'
) {
  return rustBinaryFingerprint(TERMINAL_HOST_SPEC, root, platform, arch, targetTriple, glibcFloor)
}

export function buildOrcaTerminalHost(
  output,
  arch = process.arch,
  {
    platform = process.platform,
    optional = false,
    glibcFloor = 'desktop',
    allowRustupInstall = true
  } = {}
) {
  return buildRustBinary(TERMINAL_HOST_SPEC, output, arch, {
    platform,
    optional,
    glibcFloor,
    allowRustupInstall
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const binName = process.platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
  buildOrcaTerminalHost(
    resolve('native/orca-terminal-host/.build', `${process.platform}-${process.arch}`, binName),
    process.arch,
    { glibcFloor: parseGlibcFloorArg() }
  )
}
