#!/usr/bin/env node
// `bundle` signs the JIT helper like a release's Node helper; `pack` turns the notarized, stapled result
// into the release asset. Neither runs the runtime, because both run beside signing secrets. `check` does.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { packDaemonJitAsset } from './daemon-jit-release-asset.mjs'

const require = createRequire(import.meta.url)
const jitHost = require('../macos/terminal-host-bundle/macos-daemon-jit-host-bundle.cjs')
const {
  verifyPackagedMacDaemonJitHostBoots
} = require('../desktop-distribution/runtime-verification/verify-packaged-daemon-entry.cjs')

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    'node-helper': { type: 'string' },
    runtime: { type: 'string' },
    bundle: { type: 'string' },
    identity: { type: 'string' },
    'team-id': { type: 'string' },
    'out-dir': { type: 'string' }
  }
})
function required(name) {
  if (!values[name]) {
    throw new Error(`--${name} is required`)
  }
  return resolve(values[name])
}
const run = (program, args) => execFileSync(program, args, { stdio: 'inherit' })
const verify = () =>
  jitHost.verifyMacDaemonJitHost({
    nodeHelper: required('node-helper'),
    bundle: required('bundle'),
    arch: process.arch,
    expectedTeamId: values['team-id']
  })

if (positionals[0] === 'bundle') {
  const { identity } = values
  if (!identity) {
    throw new Error('--identity is required')
  }
  await jitHost.buildMacDaemonJitHost({
    nodeHelper: required('node-helper'),
    runtimePath: required('runtime'),
    bundle: required('bundle'),
    entitlementsPath: join(import.meta.dirname, '../../../resources/build/entitlements.mac.plist'),
    signCode: (path, { entitlements }) =>
      run('/usr/bin/codesign', [
        '--force',
        '--sign',
        identity,
        '--options',
        'runtime',
        '--timestamp',
        '--entitlements',
        entitlements,
        path
      ])
  })
  verify()
} else if (positionals[0] === 'pack') {
  verify()
  run('/usr/bin/codesign', ['--verify', '--strict', '-R', '=notarized', required('bundle')])
  run('/usr/bin/xcrun', ['stapler', 'validate', required('bundle')])
  const scratch = mkdtempSync(join(tmpdir(), 'orca-daemon-jit-asset-'))
  try {
    const archive = join(scratch, 'helper.tar')
    jitHost.archiveMacDaemonJitHost(required('bundle'), archive)
    packDaemonJitAsset(archive, required('out-dir'))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
} else if (positionals[0] === 'check') {
  await verifyPackagedMacDaemonJitHostBoots(required('bundle'), {
    arch: process.arch,
    required: true
  })
} else {
  throw new Error('Use `bundle`, `pack` or `check`')
}
