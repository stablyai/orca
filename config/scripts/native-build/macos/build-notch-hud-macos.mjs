import path from 'node:path'
import { buildSwiftCliHelper } from './swift-cli-helper-macos.mjs'

export function buildNotchHud(options = {}) {
  if (process.platform !== 'darwin') {
    return
  }
  const root = path.resolve(import.meta.dirname, '../../../..')
  buildSwiftCliHelper({
    nativeDir: 'notch-hud-macos',
    executable: 'orca-notch-hud',
    minimumMacOSVersion: '13.0',
    argv: [
      ...(options.singleArch ? ['--single-arch'] : []),
      '--output',
      path.join(root, 'native/notch-hud-macos/.build/release/orca-notch-hud')
    ]
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  buildNotchHud({ singleArch: process.argv.includes('--single-arch') })
}
