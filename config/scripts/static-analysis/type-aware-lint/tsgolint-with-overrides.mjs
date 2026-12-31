#!/usr/bin/env node
// Oxlint runs this in tsgolint's place (OXLINT_TSGOLINT_PATH) to hand it the narrowed projects.
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { json } from 'node:stream/consumers'

// Importing node:process makes a piped stdin non-blocking, so readFileSync(0) throws EAGAIN on a slow writer.
const request = await json(process.stdin)
request.source_overrides = {
  ...request.source_overrides,
  ...JSON.parse(process.env.ORCA_TSGOLINT_OVERRIDES)
}
const result = spawnSync(process.env.ORCA_TSGOLINT_BINARY, process.argv.slice(2), {
  input: JSON.stringify(request),
  stdio: ['pipe', 'inherit', 'inherit']
})
process.exit(result.status ?? 1)
