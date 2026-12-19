import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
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

function sourceSearch(mode: UseSmartWorkspaceSourceArgs['mode']) {
  const client = createFakeRpcClient()
  let result: ReturnType<typeof useSmartWorkspaceSource>
  function Probe({ query }: { query: string }) {
    result = useSmartWorkspaceSource({
      client,
      enabled: true,
      mode,
      query,
      repoId: 'app',
      repos,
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
