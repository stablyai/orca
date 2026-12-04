import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoHostTarget } from '../../../shared/repository/repo-host-identity'
import { closeTestStores, createStore, makeRepo, testState } from '../persistence-test-harness'

const DEFAULTS = {
  defaultTuiAgent: 'codex' as const,
  agentLaunchChoices: { codex: { model: 'gpt-5.4', options: { effort: 'medium' } } }
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-project-agent-defaults-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

/** Wire JSON naming an agent id this host's catalog does not know. */
function payloadFromNewerClient(): Repo['agentLaunchDefaults'] {
  return JSON.parse('{"defaultTuiAgent":"future-agent"}')
}

function remoteDefaults(store: ReturnType<typeof createStore>) {
  return store.getRepos().find((repo) => repo.path === '/remote')?.agentLaunchDefaults
}

// Project defaults live on one host's repo row; only an explicit null may clear them.
it('stores project launch defaults on the owning host and clears them only on null', async () => {
  const store = createStore()
  store.addRepo(makeRepo({ id: 'same', path: '/local' }))
  store.addRepo(makeRepo({ id: 'same', path: '/remote', executionHostId: 'ssh:server' }))
  const target: RepoHostTarget = { id: 'same', executionHostId: 'ssh:server' }
  store.updateRepo(target, { agentLaunchDefaults: DEFAULTS })
  await store.flushPendingOrThrowAsync()
  await closeTestStores()

  const reopened = createStore()
  expect(
    reopened.getRepos().find((repo) => repo.path === '/local')?.agentLaunchDefaults
  ).toBeUndefined()
  expect(remoteDefaults(reopened)).toEqual(DEFAULTS)

  // A payload this host cannot read (absent, or a newer agent id) keeps what is stored.
  reopened.updateRepo(target, { agentLaunchDefaults: undefined })
  reopened.updateRepo(target, { agentLaunchDefaults: payloadFromNewerClient() })
  expect(remoteDefaults(reopened)).toEqual(DEFAULTS)

  reopened.updateRepo(target, { agentLaunchDefaults: null })
  await reopened.flushPendingOrThrowAsync()
  await closeTestStores()
  expect(remoteDefaults(createStore())).toBeUndefined()
})
