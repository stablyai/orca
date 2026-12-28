#!/usr/bin/env node
// Oxlint runs this in tsgolint's place (OXLINT_TSGOLINT_PATH) to hand it the narrowed projects.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import process from 'node:process'

const request = JSON.parse(readFileSync(0, 'utf8'))
request.source_overrides = {
  ...request.source_overrides,
  ...JSON.parse(process.env.ORCA_TSGOLINT_OVERRIDES)
}
const result = spawnSync(process.env.ORCA_TSGOLINT_BINARY, process.argv.slice(2), {
  input: JSON.stringify(request),
  stdio: ['pipe', 'inherit', 'inherit']
})
process.exit(result.status ?? 1)
