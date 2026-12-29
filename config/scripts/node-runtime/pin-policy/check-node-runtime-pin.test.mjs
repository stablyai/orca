import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COMPAT_SERVER_TARGETS,
  NODE_RUNTIME_ASSETS,
  NODE_RUNTIME_COMPAT_ASSETS,
  NODE_RUNTIME_PIN,
  SERVER_TARGETS,
  nodeRuntimeAsset,
  nodeRuntimeAssetUrl,
  nodeRuntimeAssetVersion
} from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import {
  BUN_STANDALONE_SERVER_TARGETS,
  SERVER_TARGET_TO_BUN_TARGET,
  bunTargetForServerTarget
} from '../../orcad-distribution/server-bundle/orcad-bun-targets.mjs'
import {
  nodeDistArchiveName,
  NODE_DIST_PLATFORMS
} from '../archive-identity/node-dist-archive-name.mjs'
import {
  parseTargetVersions,
  pinnedAssetVersion
} from '../archive-identity/update-node-runtime-pin.mjs'
import { findNodeRuntimePinProblems } from './check-node-runtime-pin.mjs'
import { lockfileRootImporter } from '../../package-manager/lockfile-contracts/pnpm-lockfile-root-importer.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const rootImporter = lockfileRootImporter(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))

describe('node runtime pin', () => {
  it('passes the offline consistency gate, including the unofficial riscv64 runtime', () => {
    expect(
      findNodeRuntimePinProblems({
        pin: NODE_RUNTIME_PIN,
        assets: NODE_RUNTIME_ASSETS,
        targets: SERVER_TARGETS,
        compatAssets: NODE_RUNTIME_COMPAT_ASSETS,
        compatTargets: COMPAT_SERVER_TARGETS,
        packageJson,
        rootImporter
      })
    ).toEqual([])
  })

  it('names the Node dist archive for every default and compat target', () => {
    for (const target of [...SERVER_TARGETS, ...COMPAT_SERVER_TARGETS]) {
      expect(NODE_DIST_PLATFORMS, target).toHaveProperty(target)
    }
    expect(nodeDistArchiveName(NODE_RUNTIME_PIN.version, 'linux-riscv64-glibc')).toBe(
      'node-v24.22.3-linux-riscv64.tar.gz'
    )
  })

  it('reports a target whose archive name the table cannot derive', () => {
    const problems = findNodeRuntimePinProblems({
      pin: NODE_RUNTIME_PIN,
      assets: {
        ...NODE_RUNTIME_ASSETS,
        'linux-riscv64-glibc': {
          ...NODE_RUNTIME_ASSETS['linux-riscv64-glibc'],
          archive: 'wrong.tar.gz'
        }
      },
      targets: SERVER_TARGETS,
      packageJson,
      rootImporter
    })
    expect(problems.join('\n')).toContain('linux-riscv64-glibc: archive wrong.tar.gz is not')
  })

  // Why: the 24.22.x unofficial riscv64 build crashes on SpacemiT X100 (nodejs/node#67655, fixed in 24.23.0).
  it('pins riscv64 to the 24.24.0 build that ran on the board, and only that target', () => {
    const riscv64 = NODE_RUNTIME_ASSETS['linux-riscv64-glibc']
    expect(nodeRuntimeAssetVersion(riscv64)).toBe('24.24.0')
    expect(riscv64.archive).toBe('node-v24.24.0-linux-riscv64.tar.gz')
    expect(riscv64.archiveSha256).toBe(
      '6874917367d1acfa8ac0f1c8b4cdbf87ee425a14fcfec837eef840b304341e98'
    )
    expect(riscv64.executableSha256).toBe(
      'cf49c07e729b33d1ebbf9dcc16593dac65f2662c0baef7afe2c91bcc2d23a596'
    )
    expect(riscv64.executableSize).toBe(116919888)
    expect(nodeRuntimeAssetUrl(riscv64)).toBe(
      'https://unofficial-builds.nodejs.org/download/release/v24.24.0/node-v24.24.0-linux-riscv64.tar.gz'
    )
    for (const target of [...SERVER_TARGETS, ...COMPAT_SERVER_TARGETS]) {
      const asset = nodeRuntimeAsset(target)
      expect(nodeRuntimeAssetVersion(asset), target).toBe(
        target === 'linux-riscv64-glibc' ? '24.24.0' : NODE_RUNTIME_PIN.version
      )
      expect(asset.archive, target).toBe(
        nodeDistArchiveName(nodeRuntimeAssetVersion(asset), target)
      )
    }
  })

  it('reports a version override that leaves the pin major or disagrees with the archive', () => {
    const riscv64 = NODE_RUNTIME_ASSETS['linux-riscv64-glibc']
    const problemsFor = (override) =>
      findNodeRuntimePinProblems({
        pin: NODE_RUNTIME_PIN,
        assets: { ...NODE_RUNTIME_ASSETS, 'linux-riscv64-glibc': { ...riscv64, ...override } },
        targets: SERVER_TARGETS,
        packageJson,
        rootImporter
      }).join('\n')
    expect(problemsFor({ version: '26.24.0' })).toContain(
      'version 26.24.0 leaves the Node 24 line of the pin'
    )
    expect(problemsFor({ archive: 'node-v24.22.3-linux-riscv64.tar.gz' })).toContain(
      'archive node-v24.22.3-linux-riscv64.tar.gz is not node-v24.24.0-linux-riscv64.tar.gz'
    )
    expect(problemsFor({ version: undefined })).toContain(
      'archive node-v24.24.0-linux-riscv64.tar.gz is not'
    )
  })

  it('accepts only same-major --target-version overrides for known targets', () => {
    expect(parseTargetVersions(['linux-riscv64-glibc=24.24.0'], '24.22.3')).toEqual(
      new Map([['linux-riscv64-glibc', '24.24.0']])
    )
    expect(() => parseTargetVersions(['linux-riscv64-glibc=26.24.0'], '24.22.3')).toThrow(
      'leaves the Node 24.x line'
    )
    expect(() => parseTargetVersions(['not-a-target=24.24.0'], '24.22.3')).toThrow(
      'expects a server target'
    )
    expect(() => parseTargetVersions(['linux-riscv64-glibc'], '24.22.3')).toThrow(
      'expects a server target'
    )
  })

  it('keeps a recorded override on a same-pin partial refresh, replaces it explicitly, drops it on a moved pin', () => {
    const current = { archive: 'node-v24.24.0-linux-riscv64.tar.gz', version: '24.24.0' }
    const same = {
      target: 'linux-riscv64-glibc',
      version: '24.22.3',
      previousBaseVersion: '24.22.3',
      current
    }
    expect(pinnedAssetVersion({ ...same, targetVersions: new Map() })).toBe('24.24.0')
    expect(
      pinnedAssetVersion({ ...same, targetVersions: new Map([['linux-riscv64-glibc', '24.25.0']]) })
    ).toBe('24.25.0')
    expect(
      pinnedAssetVersion({
        ...same,
        version: '24.26.0',
        previousBaseVersion: '24.22.3',
        targetVersions: new Map()
      })
    ).toBe('24.26.0')
    expect(
      pinnedAssetVersion({
        target: 'linux-x64-glibc',
        version: '24.22.3',
        previousBaseVersion: '24.22.3',
        current: { archive: 'node-v24.22.3-linux-x64.tar.gz' },
        targetVersions: new Map()
      })
    ).toBe('24.22.3')
  })

  it('keeps riscv64 in the Node-mode target list but out of standalone Bun builds', () => {
    expect(SERVER_TARGETS).toContain('linux-riscv64-glibc')
    expect(bunTargetForServerTarget('linux-riscv64-glibc')).toBeNull()
    expect(BUN_STANDALONE_SERVER_TARGETS).not.toContain('linux-riscv64-glibc')
    expect(BUN_STANDALONE_SERVER_TARGETS).toEqual(
      SERVER_TARGETS.filter((target) => target !== 'linux-riscv64-glibc')
    )
    for (const target of BUN_STANDALONE_SERVER_TARGETS) {
      expect(SERVER_TARGET_TO_BUN_TARGET[target]).toMatch(/^bun-/)
    }
  })
})
