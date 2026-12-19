import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listRegisteredWorktreeCatalog } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import { listWorktrees } from './worktree-scan-cache'

const tempRoots: string[] = []
const STRICT_BARE_KEYS = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'] as const

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function withBareRepositoryPolicy<T>(
  value: 'all' | 'explicit',
  run: () => Promise<T>
): Promise<T> {
  const previous = Object.fromEntries(STRICT_BARE_KEYS.map((key) => [key, process.env[key]]))
  process.env.GIT_CONFIG_COUNT = '1'
  process.env.GIT_CONFIG_KEY_0 = 'safe.bareRepository'
  process.env.GIT_CONFIG_VALUE_0 = value
  try {
    return await run()
  } finally {
    for (const key of STRICT_BARE_KEYS) {
      const value = previous[key]
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

function supportsExplicitBareRepositoryPolicy(repoPath: string): boolean {
  const probe = spawnSync('git', ['-C', repoPath, 'rev-parse', '--is-bare-repository'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'safe.bareRepository',
      GIT_CONFIG_VALUE_0: 'explicit'
    }
  })
  if (probe.error) {
    throw probe.error
  }
  if (probe.status === null) {
    throw new Error(`Could not check safe.bareRepository support: ${probe.stderr}`)
  }
  if (probe.status === 0) {
    return false
  }
  if (/safe\.bareRepository is ['"]explicit['"]/.test(probe.stderr)) {
    return true
  }
  throw new Error(`Could not check safe.bareRepository support: ${probe.stderr}`)
}

describe('strict bare repository worktree listing', () => {
  it.skipIf(process.platform === 'win32')(
    'shows guidance for a registered bare repository and leaves generic discovery strict',
    async (ctx) => {
      const root = await mkdtemp(path.join(tmpdir(), 'orca-strict-bare-'))
      tempRoots.push(root)
      const requested = path.join(root, 'bare.git')
      execFileSync('git', ['init', '--bare', '--quiet', requested])
      const barePath = await realpath(requested)

      if (!supportsExplicitBareRepositoryPolicy(barePath)) {
        ctx.skip('Git does not support safe.bareRepository=explicit.')
      }

      await expect(
        withBareRepositoryPolicy('all', () => listRegisteredWorktreeCatalog(barePath))
      ).resolves.toEqual([
        expect.objectContaining({ path: barePath, isBare: true, isMainWorktree: true })
      ])

      await expect(
        withBareRepositoryPolicy('explicit', () => listRegisteredWorktreeCatalog(barePath))
      ).rejects.toThrow(
        /safe\.bareRepository is explicit.*Adjust safe\.bareRepository to permit this scan/
      )

      await expect(
        withBareRepositoryPolicy('explicit', () => listWorktrees(barePath))
      ).resolves.toEqual([])
    }
  )
})
