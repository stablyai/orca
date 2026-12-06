import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildRustBinary, parseGlibcFloorArg } from './rust-binary-build.mjs'

const READER_SPEC = {
  crateName: 'orca-journal-reader',
  wrapperScript: 'config/scripts/native-build/build-orca-journal-reader.mjs',
  fallbackLabel: 'Node journal reader'
}

export function buildOrcaJournalReader(
  output,
  arch = process.arch,
  { platform = process.platform, glibcFloor = 'desktop' } = {}
) {
  if (platform !== 'darwin' && platform !== 'linux') {
    return
  }
  buildRustBinary(READER_SPEC, output, arch, { platform, glibcFloor, optional: false })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildOrcaJournalReader(
    resolve(
      'native/orca-journal-reader/.build',
      `${process.platform}-${process.arch}`,
      'orca-journal-reader'
    ),
    process.arch,
    { glibcFloor: parseGlibcFloorArg() }
  )
}
