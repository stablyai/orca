import { expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { usesVersionedOrcaHookTrust } from '../../new-workspace/creation/setup-hook-trust'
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
  const listed = [...desktop, ...aliasTwinRepos(desktop, server)]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing only calls sendRequest here.
  const client = routeTaskRepoCalls(base as unknown as RpcClient, () => listed)

  await client.sendRequest('github.repoSlug', { repo: `id:${listed[1].id}` })

  expect(listed[1].id).not.toBe('repo')
  expect(sent).toEqual([
    { params: { repo: 'id:repo' }, options: { envelope: { executionHost: 'runtime:box' } } }
  ])
})

it('still counts an aliased twin when deciding whether repo-wide hook trust applies', () => {
  const listed = [...desktop, ...aliasTwinRepos(desktop, server)]

  expect(usesVersionedOrcaHookTrust(listed, 'repo')).toBe(true)
  expect(usesVersionedOrcaHookTrust(listed, listed[1].id)).toBe(true)
})
