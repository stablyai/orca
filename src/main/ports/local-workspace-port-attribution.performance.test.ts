import fs from 'node:fs/promises'
import type * as FsPromisesModule from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspacePortProbe } from '../../shared/workspace/ports/workspace-ports'

const realpathCounter = vi.hoisted(() => ({ calls: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromisesModule>()
  return {
    ...actual,
    realpath: (...args: Parameters<typeof actual.realpath>) => {
      realpathCounter.calls += 1
      return actual.realpath(...args)
    }
  }
})

import {
  attributePortsToWorkspaces,
  clearWorkspacePortAttributionCachesForTests,
  resolveWorkspacePortProbes
} from './local-workspace-port-attribution'

describe('workspace port attribution realpath cache contract', () => {
  const tempRoots: string[] = []

  afterEach(async () => {
    clearWorkspacePortAttributionCachesForTests()
    realpathCounter.calls = 0
    await Promise.all(
      tempRoots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
    )
  })

  it.each([10, 100])(
    'issues zero realpath calls on repeat scans for %i workspaces while preserving identical attribution',
    async (n) => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-port-cache-'))
      tempRoots.push(root)
      const worktrees: WorkspacePortProbe[] = []
      for (let i = 0; i < n; i++) {
        const target = path.join(root, `wt-${i}`)
        await fs.mkdir(target)
        worktrees.push({
          id: `wt-${i}`,
          repoId: 'repo-1',
          displayName: `wt-${i}`,
          path: target
        })
      }

      realpathCounter.calls = 0
      const cold = await resolveWorkspacePortProbes(worktrees)
      expect(cold.complete).toBe(true)
      expect(realpathCounter.calls).toBe(n)

      realpathCounter.calls = 0
      const warm = await resolveWorkspacePortProbes(worktrees)
      expect(warm).toEqual(cold)
      expect(realpathCounter.calls).toBe(0)

      const samplePorts = [
        {
          host: '127.0.0.1',
          port: 3000,
          pid: 100,
          processName: 'node',
          cwd: worktrees[n - 1].path,
          commandLine: `node ${worktrees[n - 1].path}/server.js`
        }
      ]
      const firstAttribution = attributePortsToWorkspaces(samplePorts, cold.probes)
      const secondAttribution = attributePortsToWorkspaces(samplePorts, warm.probes)
      expect(secondAttribution).toEqual(firstAttribution)
      expect(secondAttribution[0]?.owner?.worktreeId).toBe(`wt-${n - 1}`)

      realpathCounter.calls = 0
      const fresh = await resolveWorkspacePortProbes(worktrees, true)
      expect(fresh).toEqual(cold)
      expect(realpathCounter.calls).toBe(n)
    }
  )
})
