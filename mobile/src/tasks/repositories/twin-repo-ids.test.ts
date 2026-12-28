import { expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  resolveCreateSetupApproval,
  usesVersionedOrcaHookTrust
} from '../../new-workspace/creation/setup-hook-trust'
import { resolveTaskStreamRepos } from './hosted-repo-selection'
import { aliasTwinRepos, twinRepoServer, withHostRepoIds } from './twin-repo-ids'

type Listed = { id: string; executionHostId: ExecutionHostId }
const desktop: Listed[] = [{ id: 'repo', executionHostId: 'local' }]
const server: Listed[] = [{ id: 'repo', executionHostId: 'runtime:box' }]

it('keeps the selected server when its desktop copy appears', () => {
  const [initial] = aliasTwinRepos(server)
  const [selected] = resolveTaskStreamRepos(
    aliasTwinRepos([...desktop, ...server]),
    new Set([initial.id]),
    null,
    false
  )

  expect(selected.executionHostId).toBe('runtime:box')
  expect(twinRepoServer(selected.id)).toBe('runtime:box')
  const create = { repo: `id:${selected.id}`, comment: 'before\u0001after' }
  expect(withHostRepoIds({ target: { kind: 'create-worktree', create } })).toEqual({
    target: { kind: 'create-worktree', create: { repo: 'id:repo', comment: 'before\u0001after' } }
  })
})

it('still counts an aliased twin when deciding whether repo-wide hook trust applies', () => {
  const listed = aliasTwinRepos([...desktop, ...server])

  expect(usesVersionedOrcaHookTrust(listed, 'repo')).toBe(true)
  expect(usesVersionedOrcaHookTrust(listed, listed[1].id)).toBe(true)
})

it("asks before creating in a desktop repo whose Always trust may be its twin's", async () => {
  const setupTrust = { contentHash: 'hash', scriptContent: 'run-me' }
  const base = { sendRequest: async () => ({ ok: true, result: { setupTrust } }) }
  const repos = aliasTwinRepos([...desktop, ...server])

  const approval = await resolveCreateSetupApproval({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check only calls sendRequest.
    client: base as unknown as RpcClient,
    trust: { repo: { all: { approvedAt: 1 } } },
    repos,
    repo: { id: 'repo', displayName: 'Repo' },
    createSource: { kind: 'base' }
  })

  expect(approval).toMatchObject({ ask: { versionOnly: true } })
})
