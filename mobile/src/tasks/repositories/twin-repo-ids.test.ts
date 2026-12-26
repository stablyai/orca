import { expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  resolveCreateSetupApproval,
  usesVersionedOrcaHookTrust
} from '../../new-workspace/creation/setup-hook-trust'
import { routeTaskRepoCalls } from './task-repo-host-routing'
import { aliasTwinRepos } from './twin-repo-ids'

type Listed = { id: string; executionHostId: ExecutionHostId }
const desktop: Listed[] = [{ id: 'repo', executionHostId: 'local' }]
const server: Listed[] = [{ id: 'repo', executionHostId: 'runtime:box' }]

it('routes a twin repo to its own host, under the id that host knows', async () => {
  const sent: unknown[] = []
  const base = {
    sendRequest: async (_method: string, params: unknown, options: unknown) => {
      sent.push({ params, options })
    }
  }
  const listed = [...desktop, ...aliasTwinRepos(['repo'], server)]
  let reachable = listed
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing only calls sendRequest here.
  const client = routeTaskRepoCalls(base as unknown as RpcClient, () => reachable)

  const repo = `id:${listed[1].id}`
  const body = 'before\u0001after'
  await client.sendRequest('github.addIssueComment', { repo, body })
  const target = { kind: 'create-worktree', create: { repo, comment: body } }
  await client.sendRequest('agent.launch', { target })

  expect(client.requestRoute?.({ repo: 'id:repo' }).client).toBe(base)
  const twinRoute = client.requestRoute?.({ repo })
  expect(twinRoute?.intermediary).toBe(base)

  reachable = desktop
  await client.sendRequest('github.addIssueComment', { repo, body })
  await twinRoute?.client.sendRequest('github.addIssueComment', { repo, body })

  expect(listed[1].id).not.toBe('repo')
  const comment = {
    params: { repo: 'id:repo', body },
    options: { envelope: { executionHost: 'runtime:box' } }
  }
  expect(sent).toEqual([
    comment,
    {
      params: { target: { kind: 'create-worktree', create: { repo: 'id:repo', comment: body } } },
      options: undefined
    },
    comment,
    comment
  ])
})

it('still counts an aliased twin when deciding whether repo-wide hook trust applies', () => {
  const listed = [...desktop, ...aliasTwinRepos(['repo'], server)]

  expect(usesVersionedOrcaHookTrust(listed, 'repo')).toBe(true)
  expect(usesVersionedOrcaHookTrust(listed, listed[1].id)).toBe(true)
})

it("asks before creating in a desktop repo whose Always trust may be its twin's", async () => {
  const setupTrust = { contentHash: 'hash', scriptContent: 'run-me' }
  const base = { sendRequest: async () => ({ ok: true, result: { setupTrust } }) }
  const repos = [...desktop, ...aliasTwinRepos(['repo'], server)]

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
