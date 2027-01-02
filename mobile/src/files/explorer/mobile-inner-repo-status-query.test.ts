import { expect, it } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { hostQueryOptions } from '../../query/host-query'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { combineInnerRepoStatuses, innerRepoStatusQuery } from './mobile-inner-repo-status-query'

const edited = { entries: [{ path: 'src/a.ts', status: 'modified', area: 'unstaged' }] }

function innerRepo(replies: object[]) {
  let calls = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a read sends one request and asks for no route.
  const client = {
    sendRequest: async () => ({ id: '1', _meta: { runtimeId: 'r' }, ...replies[calls++] })
  } as unknown as RpcClient
  const queries = createOrcaQueryClient()
  const target = { exec: 'local', worktree: 'w' } as const
  const options = hostQueryOptions(innerRepoStatusQuery, client, 'host', target, { path: 'libs/x' })
  return {
    calls: () => calls,
    read: () => queries.fetchQuery(options).catch(() => undefined),
    expire: () => queries.invalidateQueries({ queryKey: options.queryKey, refetchType: 'none' }),
    letter: () => {
      const data = queries.getQueryData(options.queryKey)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: combine reads only `data`.
      return combineInnerRepoStatuses([{ data } as never])
        .get('libs/x')
        ?.files.get('src/a.ts')
    }
  }
}

it.each([
  ['Git could not read it', { ok: true, result: { entries: [], readError: 'bad index' } }],
  [
    'the repo around it answered',
    { ok: true, result: { entries: [{ ...edited.entries[0], path: '../b.ts' }] } }
  ],
  ['the computer failed', { ok: false, error: { code: 'runtime_error', message: 'failed' } }]
])('never shows an edited file as unchanged when %s', async (_name, failed) => {
  const repo = innerRepo([{ ok: true, result: edited }, failed])
  await repo.read()
  await repo.expire()
  await repo.read()
  expect(repo.calls()).toBe(2)
  expect(repo.letter()).toBe('modified')
})

it('asks a computer that refuses phones once', async () => {
  const error = { code: 'method_not_found', message: 'Unknown method' }
  const repo = innerRepo([{ ok: false, error }])
  await repo.read()
  await repo.read()
  expect(repo.calls()).toBe(1)
  expect(repo.letter()).toBeUndefined()
})
