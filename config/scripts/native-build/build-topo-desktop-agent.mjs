import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildRustBinary, parseGlibcFloorArg, rustBinaryFingerprint } from './rust-binary-build.mjs'

const DESKTOP_AGENT_SPEC = {
  crateName: 'topo-desktop-agent',
  wrapperScript: 'config/scripts/native-build/build-topo-desktop-agent.mjs',
  fallbackLabel: 'system VNC server'
}

export function topoDesktopAgentFingerprint(
  root,
  platform,
  arch,
  targetTriple = 'host',
  glibcFloor = 'desktop'
) {
  return rustBinaryFingerprint(DESKTOP_AGENT_SPEC, root, platform, arch, targetTriple, glibcFloor)
}

export function buildTopoDesktopAgent(
  output,
  arch = process.arch,
  { platform = process.platform, optional = false, glibcFloor = 'desktop' } = {}
) {
  return buildRustBinary(DESKTOP_AGENT_SPEC, output, arch, { platform, optional, glibcFloor })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const binName = process.platform === 'win32' ? 'topo-desktop-agent.exe' : 'topo-desktop-agent'
  buildTopoDesktopAgent(
    resolve('native/topo-desktop-agent/.build', `${process.platform}-${process.arch}`, binName),
    process.arch,
    { glibcFloor: parseGlibcFloorArg() }
  )
}
