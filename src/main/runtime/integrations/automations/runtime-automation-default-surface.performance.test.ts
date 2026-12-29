// PR #76163: create must reuse the resolved repo for Chat support instead of selecting it again.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { Repo } from '#shared/repository/repo-types'

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it.each([
  [12, 12],
  [120, 120]
])('compares each of %i repo selectors once on a Chat-default create', async (size, expected) => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-surface-perf-'))
  const store = createStore()
  store.updateSettings({
    agentDefaultSurface: 'chat',
    agentCmdOverrides: { claude: process.execPath }
  })
  for (let index = 0; index < size; index++) {
    store.addRepo({
      id: `repo-${index}`,
      path: join(testState.dir, `repo-${index}`),
      displayName: `Repo ${index}`,
      badgeColor: '#fff',
      addedAt: index
    })
  }
  const runtime = new OrcaRuntimeService(store)
  const getRepos = store.getRepos.bind(store)
  let comparisons = 0
  vi.spyOn(store, 'getRepos').mockImplementation(() => {
    const repos = getRepos()
    const filter = repos.filter.bind(repos)
    repos.filter = (matches: (repo: Repo, index: number, rows: Repo[]) => unknown) =>
      filter((repo, index, rows) => {
        comparisons++
        return matches(repo, index, rows)
      })
    return repos
  })

  const created = await runtime.parts.commands.automations.create({
    name: 'Check status',
    prompt: 'Check status',
    agentId: 'claude',
    repo: 'id:repo-0',
    rrule: '0 9 * * *',
    dtstart: Date.parse('2026-12-01T09:00:00Z')
  })

  expect(created.surface).toBe('chat')
  expect(comparisons).toBe(expected)
})
