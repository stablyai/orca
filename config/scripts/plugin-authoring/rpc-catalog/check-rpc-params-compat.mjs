// Fail when a change makes the host reject RPC params that clients built from the base commit still send.
// Usage: node check-rpc-params-compat.mjs [base-ref]   (default: PR base, ORCA_CODE_QUALITY_BASE, origin/main, main)
// An intended break is acknowledged by a commit trailer in base..HEAD: `Rpc-Params-Break: <method> <why>`.
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { resolveComparisonBase } from '../../preflight/changed-checks/check-changed-code-quality.mjs'
import { findParamsBreakingChanges } from './rpc-params-compat.mjs'
import { REPO_ROOT, registryExistsAt } from './rpc-registry-bundle.mjs'
import { loadRpcParamsWireSchemas } from './rpc-params-wire-schemas.mjs'

const requested = process.argv[2]
const base = resolveComparisonBase(REPO_ROOT, requested)
const shortBase = execFileSync('git', ['rev-parse', '--short', base], {
  cwd: REPO_ROOT,
  encoding: 'utf8',
  windowsHide: true
}).trim()

function acknowledgedMethods(baseRef) {
  const trailers = execFileSync(
    'git',
    ['log', '--format=%(trailers:key=Rpc-Params-Break,valueonly)', `${baseRef}..HEAD`],
    { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true }
  )
  return new Set(
    trailers
      .split('\n')
      .map((line) => line.trim().split(/\s+/)[0])
      .filter(Boolean)
  )
}

if (!registryExistsAt(base)) {
  console.log(`rpc params compat: ${shortBase} has no RPC method registry; nothing to compare.`)
} else {
  const [baseSchemas, headSchemas] = [
    await loadRpcParamsWireSchemas({ ref: base }),
    await loadRpcParamsWireSchemas()
  ]
  const acknowledged = acknowledgedMethods(base)
  const found = findParamsBreakingChanges(baseSchemas, headSchemas)
  const breaks = found.filter(({ method }) => !acknowledged.has(method))
  for (const { method, path, reason } of found.filter(({ method }) => acknowledged.has(method))) {
    console.log(`rpc params compat: acknowledged break  ${method}  ${path}: ${reason}`)
  }
  if (breaks.length === 0) {
    console.log(
      `rpc params compat: ${Object.keys(headSchemas).length} methods accept everything ${shortBase} clients send.`
    )
  } else {
    console.error(
      `✗ ${breaks.length} RPC params change(s) reject what clients built from ${shortBase} still send:\n`
    )
    for (const { method, path, reason } of breaks) {
      console.error(`  ${method}  ${path}: ${reason}`)
    }
    console.error(
      '\nKeep the old shape accepted (add fields as optional, widen instead of narrow, keep removed methods\n' +
        'answering), or gate the new shape behind a runtime capability so older clients never send it.\n' +
        'If the break is intended, say why in a commit trailer:  Rpc-Params-Break: <method> <reason>'
    )
    process.exitCode = 1
  }
}
