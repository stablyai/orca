import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess,
  type SentRequest
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  useSmartWorkspaceSource,
  type UseSmartWorkspaceSourceArgs
} from './use-smart-workspace-source'

const repos = ['app', 'tools'].map((id) => ({
  id,
  displayName: id,
  slug: { owner: 'acme', repo: id }
}))
let renderer: ReactTestRenderer | undefined

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

function rpcRefusal(id: string, code: string, message: string): RpcResponse {
  return { id, ok: false, error: { code, message }, _meta: { runtimeId: 'runtime-a' } }
}

function readRepoSlugParams(raw: unknown): { repo?: string; wakeWslDistro?: boolean } {
  if (typeof raw !== 'object' || raw === null) {
    return {}
  }
  const repo = 'repo' in raw && typeof raw.repo === 'string' ? raw.repo : undefined
  const wakeWslDistro =
    'wakeWslDistro' in raw && typeof raw.wakeWslDistro === 'boolean' ? raw.wakeWslDistro : undefined
  return {
    ...(repo !== undefined ? { repo } : {}),
    ...(wakeWslDistro !== undefined ? { wakeWslDistro } : {})
  }
}

function sourceSearch(
  mode: UseSmartWorkspaceSourceArgs['mode'],
  candidateRepos: UseSmartWorkspaceSourceArgs['repos'] = repos
) {
  const client = createFakeRpcClient()
  let result: ReturnType<typeof useSmartWorkspaceSource>
  function Probe({ query }: { query: string }) {
    result = useSmartWorkspaceSource({
      client,
      enabled: true,
      mode,
      query,
      repoId: 'app',
      repos: candidateRepos,
      jiraSites: [],
      githubAvailable: true,
      gitlabAvailable: true,
      jiraAvailable: true,
      linearAvailable: false,
      mrStateFilter: 'opened'
    })
    return null
  }
  return {
    async enter(query: string) {
      await act(async () => {
        const probe = <Probe query={query} />
        if (renderer) {
          renderer.update(probe)
        } else {
          renderer = create(probe)
        }
      })
      return result
    },
    async settle(replies: Record<string, unknown>) {
      await act(async () => {
        await vi.runOnlyPendingTimersAsync()
        for (const request of client.requests.splice(0)) {
          request.resolve(rpcSuccess(request.method, replies[request.method]))
        }
      })
      return result
    },
    async settleEach(respond: (request: SentRequest) => RpcResponse | Error) {
      await act(async () => {
        await vi.runOnlyPendingTimersAsync()
        while (client.requests.length > 0) {
          for (const request of client.requests.splice(0)) {
            const outcome = respond(request)
            if (outcome instanceof Error) {
              request.reject(outcome)
            } else {
              request.resolve(outcome)
            }
          }
          await Promise.resolve()
        }
      })
      return result
    }
  }
}

it('holds ordinary search rows but drops the wrong repo and its switch prompt as the URL changes', async () => {
  const search = sourceSearch('github')
  const item = {
    type: 'issue',
    number: 7,
    title: 'Crash',
    labels: [],
    url: 'https://github.com/acme/app/issues/7'
  }
  await search.enter('cra')
  await search.settle({ 'github.listWorkItems': { items: [item] } })
  expect((await search.enter('cras')).rows.map((row) => row.kind)).toEqual(['github'])
  expect((await search.enter('https://github.com/acme/tools/issues/7')).rows).toEqual([])
  const other = await search.settle({ 'github.listWorkItems': { items: [] } })
  expect(other.crossRepoPrompt?.matchingRepo.id).toBe('tools')
  expect((await search.enter(item.url)).crossRepoPrompt).toBeNull()
  const resolved = await search.settle({
    'github.listWorkItems': { items: [] },
    'github.workItemByOwnerRepo': item
  })
  expect(resolved.rows.map((row) => row.value)).toEqual(['github-app-issue-7'])
})

it('retries a refused origin slug lookup after WSL starts without waking passively or re-probing confirmed results', async () => {
  const forkRepos = [
    { id: 'app', displayName: 'app', slug: { owner: 'acme', repo: 'app' } },
    { id: 'local-only', displayName: 'local-only', slug: null },
    { id: 'fork', displayName: 'fork', slug: { owner: 'upstream', repo: 'tool' } }
  ]
  const search = sourceSearch('github', forkRepos)
  const slugRequests: { repo?: string; wakeWslDistro?: boolean }[] = []
  let distroRunning = false
  const respond = (request: SentRequest): RpcResponse => {
    if (request.method === 'github.listWorkItems') {
      return rpcSuccess(request.method, { items: [] })
    }
    if (request.method === 'github.workItemByOwnerRepo') {
      return rpcSuccess(request.method, null)
    }
    if (request.method === 'github.repoSlug') {
      const params = readRepoSlugParams(request.args[1])
      slugRequests.push(params)
      if (params.repo === 'id:app') {
        return rpcSuccess(request.method, { owner: 'acme', repo: 'app' })
      }
      if (params.repo === 'id:local-only') {
        return rpcSuccess(request.method, null)
      }
      if (params.repo === 'id:fork') {
        return distroRunning
          ? rpcSuccess(request.method, { owner: 'alice', repo: 'tool' })
          : rpcRefusal(request.method, 'runtime_error', 'WSL distro Ubuntu is stopped')
      }
    }
    return rpcSuccess(request.method, null)
  }

  const forkIssueUrl = 'https://github.com/alice/tool/issues/42'
  await search.enter(forkIssueUrl)
  const whileStopped = await search.settleEach(respond)
  expect(whileStopped.crossRepoPrompt).toBeNull()
  expect(slugRequests).toEqual([{ repo: 'id:app' }, { repo: 'id:local-only' }, { repo: 'id:fork' }])

  distroRunning = true
  slugRequests.length = 0
  await search.enter('other')
  await search.settleEach(respond)
  await search.enter(forkIssueUrl)
  const afterStart = await search.settleEach(respond)

  expect(afterStart.crossRepoPrompt?.matchingRepo.id).toBe('fork')
  expect(slugRequests).toEqual([{ repo: 'id:fork' }])
})

it('retries after a transport error without poisoning the drawer slug cache', async () => {
  const forkRepos = [
    { id: 'app', displayName: 'app', slug: { owner: 'acme', repo: 'app' } },
    { id: 'fork', displayName: 'fork', slug: { owner: 'upstream', repo: 'tool' } }
  ]
  const search = sourceSearch('github', forkRepos)
  const slugRequests: string[] = []
  let failFork = true
  const respond = (request: SentRequest): RpcResponse | Error => {
    if (request.method === 'github.listWorkItems') {
      return rpcSuccess(request.method, { items: [] })
    }
    if (request.method === 'github.repoSlug') {
      const params = readRepoSlugParams(request.args[1])
      slugRequests.push(params.repo ?? '')
      if (params.repo === 'id:app') {
        return rpcSuccess(request.method, { owner: 'acme', repo: 'app' })
      }
      if (params.repo === 'id:fork' && failFork) {
        return new Error('transport closed')
      }
      return rpcSuccess(request.method, { owner: 'alice', repo: 'tool' })
    }
    return rpcSuccess(request.method, null)
  }

  const forkIssueUrl = 'https://github.com/alice/tool/issues/42'
  await search.enter(forkIssueUrl)
  expect((await search.settleEach(respond)).crossRepoPrompt).toBeNull()

  failFork = false
  slugRequests.length = 0
  await search.enter('reset')
  await search.settleEach(respond)
  await search.enter(forkIssueUrl)
  expect((await search.settleEach(respond)).crossRepoPrompt?.matchingRepo.id).toBe('fork')
  expect(slugRequests).toEqual(['id:fork'])
})
