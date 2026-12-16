import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { projectHostSetupProjectionFromRepos } from '../../../../shared/project/host-setup/project-host-setup-projection'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { resolveChatProjectEnv } from './chat-project-env'

it('keeps a project environment out of a worker launched in the same user checkout', async () => {
  const repo = { id: 'api', displayName: 'API', path: '/projects/api', badgeColor: '', addedAt: 1 }
  const { projects, setups } = projectHostSetupProjectionFromRepos([repo])
  const store = partialRuntimeStore({
    getRepo: () => repo,
    getProjects: () =>
      projects.map((project) => ({ ...project, config: { envVars: { API_TOKEN: 'fixture' } } })),
    getProjectHostSetups: () => [...setups]
  })
  const record = agentSessionRecordFixture()
  const worktreeId = composeWorktreeId(repo.id, repo.path)
  record.location.workspaceId = worktreeId
  const read = () =>
    resolveChatProjectEnv(
      record,
      store,
      () => [],
      () => null
    )
  expect(await read()).toEqual({ API_TOKEN: 'fixture' })
  const { sessionId } = record
  const handle = mintStructuredWorkerHandle()
  structuredWorkerIdentities.register({
    handle,
    sessionId,
    worktreeId,
    agent: 'claude',
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    hostScope: { kind: 'local', hostId: 'local' }
  })
  try {
    expect(await read()).toEqual({})
  } finally {
    structuredWorkerIdentities.forget(handle)
  }
})
