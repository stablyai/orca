import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { materializeServeSimRuntime } from './serve-sim-runtime-materializer'

describe('materializeServeSimRuntime', () => {
  let rootDir: string | undefined

  afterEach(() => {
    if (rootDir) {
      rmSync(rootDir, { recursive: true, force: true })
      rootDir = undefined
    }
  })

  function createBundledServeSim(baseDir: string, nativeMarker: string): string {
    const nodeModulesDir = join(baseDir, 'node_modules')
    const packageDir = join(nodeModulesDir, 'serve-sim')
    mkdirSync(join(packageDir, 'dist'), { recursive: true })
    mkdirSync(join(nodeModulesDir, 'dep-a'), { recursive: true })
    writeFileSync(
      join(packageDir, 'package.json'),
      JSON.stringify({ name: 'serve-sim', dependencies: { 'dep-a': '^1.0.0' } })
    )
    writeFileSync(join(packageDir, 'dist', 'serve-sim.js'), 'export {}\n')
    writeFileSync(join(packageDir, 'dist', 'serve-sim-native.node'), nativeMarker)
    writeFileSync(join(nodeModulesDir, 'dep-a', 'package.json'), '{"name":"dep-a"}')
    return packageDir
  }

  it('keys materialized copies by version and architecture so same-version arch swaps do not reuse wrong-arch binaries', async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-serve-sim-mat-'))
    const targetRootDir = join(rootDir, 'serve-sim-runtime')
    const bundleDir = join(rootDir, 'bundle')
    const bundledPackageDir = createBundledServeSim(bundleDir, 'x64-slice')

    // Pre-existing legacy un-arch-qualified directory should be pruned on materialization.
    mkdirSync(join(targetRootDir, '1.2.3'), { recursive: true })

    const x64Dir = await materializeServeSimRuntime({
      bundledPackageDir,
      targetRootDir,
      version: '1.2.3',
      arch: 'x64',
      clearQuarantine: () => {}
    })
    expect(x64Dir).toBe(join(targetRootDir, '1.2.3-x64', 'node_modules', 'serve-sim'))
    expect(readFileSync(join(x64Dir!, 'dist', 'serve-sim-native.node'), 'utf8')).toBe('x64-slice')
    expect(existsSync(join(targetRootDir, '1.2.3'))).toBe(false)

    // Simulate swapping the app bundle in-place to the arm64 slice of the exact same version.
    writeFileSync(join(bundledPackageDir, 'dist', 'serve-sim-native.node'), 'arm64-slice')

    const arm64Dir = await materializeServeSimRuntime({
      bundledPackageDir,
      targetRootDir,
      version: '1.2.3',
      arch: 'arm64',
      clearQuarantine: () => {}
    })
    expect(arm64Dir).toBe(join(targetRootDir, '1.2.3-arm64', 'node_modules', 'serve-sim'))
    expect(readFileSync(join(arm64Dir!, 'dist', 'serve-sim-native.node'), 'utf8')).toBe(
      'arm64-slice'
    )
    expect(existsSync(join(targetRootDir, '1.2.3-x64'))).toBe(false)
  })

  it('recopies when the bundled serve-sim changes under the same Orca version', async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-serve-sim-mat-'))
    const targetRootDir = join(rootDir, 'serve-sim-runtime')
    const bundledPackageDir = createBundledServeSim(join(rootDir, 'bundle'), 'old-helper')
    const options = { bundledPackageDir, targetRootDir, version: '1.2.3', arch: 'arm64' }
    await materializeServeSimRuntime({ ...options, clearQuarantine: () => {} })

    writeFileSync(
      join(bundledPackageDir, 'package.json'),
      JSON.stringify({ name: 'serve-sim', version: '0.1.50', dependencies: { 'dep-a': '^1.0.0' } })
    )
    writeFileSync(join(bundledPackageDir, 'dist', 'serve-sim-native.node'), 'new-helper')

    const packageDir = await materializeServeSimRuntime({ ...options, clearQuarantine: () => {} })
    expect(readFileSync(join(packageDir!, 'dist', 'serve-sim-native.node'), 'utf8')).toBe(
      'new-helper'
    )
  })

  it('deduplicates concurrent materializations for the same version and architecture', async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-serve-sim-mat-'))
    const targetRootDir = join(rootDir, 'serve-sim-runtime')
    const bundledPackageDir = createBundledServeSim(join(rootDir, 'bundle'), 'slice')
    let releaseQuarantine: () => void = () => {}
    let markStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    let clearCalls = 0
    const clearQuarantine = async (): Promise<void> => {
      clearCalls += 1
      markStarted()
      await new Promise<void>((resolve) => {
        releaseQuarantine = resolve
      })
    }
    const options = {
      bundledPackageDir,
      targetRootDir,
      version: '2.0.0',
      arch: 'arm64',
      clearQuarantine
    }

    const first = materializeServeSimRuntime(options)
    const second = materializeServeSimRuntime(options)
    expect(second).toBe(first)
    await started
    releaseQuarantine()

    const [firstDir, secondDir] = await Promise.all([first, second])
    expect(firstDir).toBe(join(targetRootDir, '2.0.0-arm64', 'node_modules', 'serve-sim'))
    expect(secondDir).toBe(firstDir)
    expect(clearCalls).toBe(1)
  })
})
