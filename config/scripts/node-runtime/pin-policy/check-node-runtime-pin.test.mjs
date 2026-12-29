import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COMPAT_SERVER_TARGETS,
  NODE_RUNTIME_ASSETS,
  NODE_RUNTIME_COMPAT_ASSETS,
  NODE_RUNTIME_PIN,
  SERVER_TARGETS
} from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import {
  nodeDistArchiveName,
  NODE_DIST_PLATFORMS
} from '../archive-identity/node-dist-archive-name.mjs'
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
})
