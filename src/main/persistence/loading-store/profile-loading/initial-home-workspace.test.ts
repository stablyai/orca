import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'

type SwapHooks = {
  beforeCreating?: (path: string) => void
  afterCreating?: (path: string) => void
  afterInspecting?: (path: string) => void
}
const swap = vi.hoisted((): SwapHooks => ({}))

vi.mock('node:fs/promises', async (importActual) => {
  const actual = await importActual<typeof FsPromises>()
  return {
    ...actual,
    mkdir: async (path: string) => {
      swap.beforeCreating?.(path)
      await actual.mkdir(path)
      swap.afterCreating?.(path)
    },
    lstat: async (path: string, options: { bigint: true }) => {
      const stat = await actual.lstat(path, options)
      swap.afterInspecting?.(path)
      return stat
    }
  }
})

import { createInitialHomeProject } from './initial-home-workspace'

const home = mkdtempSync(join(tmpdir(), 'orca-home-anchor-'))

afterEach(() => {
  swap.beforeCreating = undefined
  swap.afterCreating = undefined
  swap.afterInspecting = undefined
  rmSync(home, { recursive: true, force: true })
})

it('never adopts an existing Home when the parent is restored before the first inspection', async () => {
  mkdirSync(home, { recursive: true })
  installFakeAppEnvironment({ getPath: () => home })
  const projects = join(home, 'orca', 'projects')
  const leaf = join(projects, 'Home')
  mkdirSync(leaf, { recursive: true })
  writeFileSync(join(leaf, 'private.txt'), 'existing')
  swap.afterCreating = (path) => {
    if (path === leaf) {
      unlinkSync(projects)
      renameSync(`${projects}.real`, projects)
    }
  }
  swap.beforeCreating = (path) => {
    if (path === leaf) {
      renameSync(projects, `${projects}.real`)
      mkdirSync(join(home, 'decoy'))
      symlinkSync(join(home, 'decoy'), projects, 'junction')
    }
  }

  expect((await createInitialHomeProject())?.path).toBe(join(home, 'Orca Home'))
})
