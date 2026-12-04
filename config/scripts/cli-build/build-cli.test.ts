import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildCli } from './build-cli.mjs'

// Regression guard: the CLI build must ship the raw doubao worker adapter .mjs into
// out/shared/** (electron-builder asarUnpack source for app.asar.unpacked), because tsc
// never copies non-TS assets. The adapter source is a REQUIRED distribution asset: a
// missing source fails the build loudly and stale out/ bytes are never mistaken for a
// fresh copy. check/execute are stubbed only at this test boundary; no Bun download,
// no real compiler run, no output clearing.

const NEW_ADAPTER_BYTES = 'export {} // adapter current'
const STALE_ADAPTER_BYTES = 'export {} // adapter STALE previous build'

const roots = []

function writeShim(root, relPath, manifest) {
  const p = join(root, relPath)
  mkdirSync(join(root, relPath, '..'), { recursive: true })
  writeFileSync(p, JSON.stringify(manifest))
}


function makeCase({ withAdapter = true, withStaleOutput = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'orca-build-cli-case-'))
  roots.push(root)
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fake-case', private: true }))
  // - tsrs branch: node_modules/tsrs/package.json (resolved eagerly by createRequire).
  // - bun branch: config/package.json + config/node_modules/typescript/package.json
  //   (resolveProjectCompiler) and an injected resolveBunExecutable (never executed).
  writeShim(root, 'node_modules/tsrs/package.json', { name: 'tsrs', version: '0.0.0' })
  writeShim(root, 'config/package.json', { name: 'fake-case-config', private: true })
  writeShim(root, 'config/node_modules/typescript/package.json', {
    name: 'typescript',
    version: '0.0.0-fake',
    bin: { tsc: 'bin/tsc' }
  })
  if (withAdapter) {
    mkdirSync(join(root, 'src', 'shared', 'agent-launch', 'startup'), { recursive: true })
    writeFileSync(join(root, 'src', 'shared', 'agent-launch', 'startup', 'doubao-worker-adapter.mjs'), NEW_ADAPTER_BYTES)
    writeFileSync(
      join(root, 'src', 'shared', 'agent-launch', 'startup', 'fake-doubao-cli.mjs'),
      'export {} // fixture must never ship'
    )
  }
  if (withStaleOutput) {
    const shippedDir = join(root, 'out', 'shared', 'agent-launch', 'startup')
    mkdirSync(shippedDir, { recursive: true })
    writeFileSync(join(shippedDir, 'doubao-worker-adapter.mjs'), STALE_ADAPTER_BYTES)
  }
  return root
}

const shipped = (root) => join(root, 'out', 'shared', 'agent-launch', 'startup', 'doubao-worker-adapter.mjs')
const okExecute = async () => ({ code: 0 })
const stubCheck = async () => []
const fakeBun = () => 'C:/nonexistent/bun-never-executed'

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

describe('buildCli worker adapter distribution', () => {
  it('tsrs branch: copies the doubao adapter into out/shared and never copies fixtures', async () => {
    const root = makeCase()
    await buildCli({ root, check: stubCheck, execute: okExecute, compiler: 'tsrs' })
    expect(readFileSync(shipped(root), 'utf8')).toBe(NEW_ADAPTER_BYTES)
    expect(existsSync(join(root, 'out', 'shared', 'agent-launch', 'startup', 'fake-doubao-cli.mjs'))).toBe(false)
  })

  it('bun branch: ships the adapter through the same copy step', async () => {
    const root = makeCase()
    await buildCli({ root, check: stubCheck, execute: okExecute, compiler: 'bun', resolveBunExecutable: fakeBun })
    expect(readFileSync(shipped(root), 'utf8')).toBe(NEW_ADAPTER_BYTES)
  })

  it('bun branch: missing adapter source fails the build', async () => {
    const root = makeCase({ withAdapter: false })
    await expect(
      buildCli({ root, check: stubCheck, execute: okExecute, compiler: 'bun', resolveBunExecutable: fakeBun })
    ).rejects.toThrow('Required worker adapter asset missing')
    expect(existsSync(shipped(root))).toBe(false)
  })

  it('tsrs branch: emit failure never reaches the copy step', async () => {
    const root = makeCase({ withStaleOutput: true })
    let executed = 0
    const execute = async () => {
      executed += 1
      return { code: 2 }
    }
    await expect(buildCli({ root, check: stubCheck, execute, compiler: 'tsrs' })).rejects.toThrow(
      'CLI compilation failed'
    )
    expect(executed).toBe(1)
    expect(readFileSync(shipped(root), 'utf8')).toBe(STALE_ADAPTER_BYTES)
  })

  it('tsrs branch: missing source + fresh out fails closed', async () => {
    const root = makeCase({ withAdapter: false })
    await expect(buildCli({ root, check: stubCheck, execute: okExecute, compiler: 'tsrs' })).rejects.toThrow(
      'Required worker adapter asset missing'
    )
    expect(existsSync(shipped(root))).toBe(false)
  })

  it('tsrs branch: missing source + stale shipped adapter fails without replacing stale bytes', async () => {
    const root = makeCase({ withAdapter: false, withStaleOutput: true })
    await expect(buildCli({ root, check: stubCheck, execute: okExecute, compiler: 'tsrs' })).rejects.toThrow(
      'Required worker adapter asset missing'
    )
    // Old artifact preserved byte-identical and never presented as the new product.
    expect(readFileSync(shipped(root), 'utf8')).toBe(STALE_ADAPTER_BYTES)
  })
})
