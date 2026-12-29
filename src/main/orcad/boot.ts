import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { ORCAD_SERVER_ENTRY_FILENAME } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { assertOrcadServerRuntime } from './runtime-launch/orcad-bundled-runtime'
import { enableOrcadCompileCache } from './runtime-launch/orcad-compile-cache'
import {
  holdOrcadServerFiles,
  type OrcadServerFileHashes
} from './runtime-launch/orcad-server-code-files'

declare const ORCAD_SERVER_FILES: OrcadServerFileHashes

// launcher.cjs loads this on the server's own Node and reports what it throws.
assertOrcadServerRuntime()
const entry = realpathSync(process.argv[1] ?? __filename)
const server = join(dirname(entry), ORCAD_SERVER_ENTRY_FILENAME)
if (!holdOrcadServerFiles(dirname(entry), ORCAD_SERVER_FILES)) {
  throw new Error('The Orca server does not match its launcher')
}

async function loadServer(): Promise<void> {
  const build = createHash('sha256').update(JSON.stringify(ORCAD_SERVER_FILES)).digest('hex')
  await enableOrcadCompileCache(dirname(entry), build)
  createRequire(entry)(server)
}

void loadServer()
