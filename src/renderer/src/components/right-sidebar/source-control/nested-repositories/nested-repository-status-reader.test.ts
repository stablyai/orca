import { expect, it, vi } from 'vitest'
import type { NestedRepositoryStatusEntry } from '../../../../../../shared/git/status/nested-repository-status-types'
import { createNestedRepositoryStatusReader } from './nested-repository-status-reader'

function entry(path: string, branch: string): NestedRepositoryStatusEntry {
  return {
    repositoryPath: path,
    status: { branch, entries: [], conflictOperation: 'unknown' }
  }
}

it('coalesces concurrent reads into one batch and drops a superseded snapshot', async () => {
  const calls: string[][] = []
  let revision = 0
  let releaseFirst!: () => void
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const applied: string[] = []
  const reader = createNestedRepositoryStatusReader(
    async (paths) => {
      calls.push([...paths])
      const snapshot = revision
      if (calls.length === 1) {
        await firstGate
      }
      return paths.map((path) => entry(path, String(snapshot)))
    },
    (statusEntry) => applied.push(`${statusEntry.repositoryPath}/${statusEntry.status?.branch}`),
    () => {},
    () => {}
  )

  const sweep = reader.read(['edited', 'sibling'])
  await vi.waitFor(() => expect(calls).toHaveLength(1))
  expect(calls[0]).toEqual(['edited', 'sibling'])
  expect(reader.busy).toBe(true)

  revision++
  const refresh = reader.read(['edited'])
  releaseFirst()
  await Promise.all([sweep, refresh])

  expect(calls).toHaveLength(2)
  expect(applied).toContain('sibling/0')
  expect(applied).toContain('edited/1')
  expect(applied).not.toContain('edited/0')
  expect(reader.busy).toBe(false)
})
