import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'

const swap = vi.hoisted(() => ({
  beforeCreating: undefined as ((path: string) => void) | undefined,
  afterInspecting: undefined as ((path: string) => void) | undefined
}))

vi.mock('node:fs/promises', async (importActual) => {
  const actual = await importActual<typeof FsPromises>()
  return {
    ...actual,
    mkdir: async (path: string) => {
      swap.beforeCreating?.(path)
      return actual.mkdir(path)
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
  swap.afterInspecting = undefined
  rmSync(home, { recursive: true, force: true })
})

it('rejects a Home created through a parent that was swapped during the reservation', async () => {
  installFakeAppEnvironment({ getPath: () => home })
  const projects = join(home, 'orca', 'projects')
  const aside = join(home, 'orca', 'projects.real')
  const decoy = join(home, 'decoy')
  mkdirSync(projects, { recursive: true })
  mkdirSync(decoy)
  const leaf = join(projects, 'Home')
  // The parent points elsewhere while Home is made and first inspected, then the original returns.
  swap.beforeCreating = (path) => {
    if (path === leaf) {
      renameSync(projects, aside)
      symlinkSync(decoy, projects, 'junction')
    }
  }
  swap.afterInspecting = (path) => {
    if (path === leaf) {
      swap.afterInspecting = undefined
      unlinkSync(projects)
      renameSync(aside, projects)
    }
  }

  const project = await createInitialHomeProject()

  expect(readdirSync(decoy)).toEqual(['Home'])
  expect(project?.path).toBe(join(home, 'Orca Home'))
})
