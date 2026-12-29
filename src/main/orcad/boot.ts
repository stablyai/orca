import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import {
  ORCAD_SERVER_CODE_FILENAMES,
  ORCAD_SERVER_ENTRY_FILENAME
} from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { assertOrcadServerRuntime } from './runtime-launch/orcad-bundled-runtime'
import { enableOrcadCompileCache } from './runtime-launch/orcad-compile-cache'

declare const ORCAD_SERVER_SHA256: string

// launcher.cjs loads this on the server's own Node and reports what it throws.
assertOrcadServerRuntime()
const entry = realpathSync(process.argv[1] ?? __filename)
const server = join(dirname(entry), ORCAD_SERVER_ENTRY_FILENAME)
const hash = createHash('sha256')
for (const filename of [ORCAD_SERVER_ENTRY_FILENAME, ...ORCAD_SERVER_CODE_FILENAMES]) {
  hash.update(readFileSync(join(dirname(entry), filename)))
}
if (hash.digest('hex') !== ORCAD_SERVER_SHA256) {
  throw new Error('The Orca server does not match its launcher')
}

async function loadServer(): Promise<void> {
  await enableOrcadCompileCache(dirname(entry), ORCAD_SERVER_SHA256)
  createRequire(entry)(server)
}

void loadServer()
