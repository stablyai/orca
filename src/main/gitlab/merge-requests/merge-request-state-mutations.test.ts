import { beforeEach, expect, it, vi } from 'vitest'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { _resetKnownHostsCache } from '../projects/gitlab-known-host-probe'
import { mergeMR } from './merge-request-state-mutations'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

const REVIEWED = 'a'.repeat(40)
const PUSHED_LATER = 'b'.repeat(40)
const server: {
  head: string
  merged: string | null
  squash: boolean
  squashRequired: boolean
  refuseMerge: boolean
  landed: 'every commit' | 'one squashed commit' | null
} = {
  head: REVIEWED,
  merged: null,
  squash: false,
  squashRequired: false,
  refuseMerge: false,
  landed: null
}

beforeEach(() => {
  _resetKnownHostsCache()
  Object.assign(server, {
    head: REVIEWED,
    merged: null,
    squash: false,
    squashRequired: false,
    refuseMerge: false,
    landed: null
  })
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    if (args[0] === 'mr' && args[1] === 'merge') {
      if (server.refuseMerge || (server.squashRequired && !server.squash)) {
        throw new Error('405 Method Not Allowed')
      }
      server.merged = server.head
      server.landed =
        server.squash || server.squashRequired ? 'one squashed commit' : 'every commit'
    }
    if (args.includes('PUT')) {
      server.squash = args.includes('squash=true')
    }
    if (args[0] === 'auth') {
      return { stdout: 'gitlab.com:\n', stderr: '' }
    }
    const reply =
      args.at(-1) === 'projects/team%2Fapp/merge_requests/7'
        ? {
            sha: server.head,
            state: server.merged ? 'merged' : 'opened',
            squash: server.squash,
            squash_on_merge: server.squash || server.squashRequired
          }
        : {}
    return { stdout: JSON.stringify(reply), stderr: '' }
  })
})

const mergeWith = (method: 'merge' | 'rebase' | undefined) =>
  mergeMR('/repo', 7, method, undefined, null, { host: 'gitlab.com', path: 'team/app' }, REVIEWED)
const rebaseAndMerge = () => mergeWith('rebase')

it('does not rebase and merge commits pushed after the review', async () => {
  server.head = PUSHED_LATER
  expect(await rebaseAndMerge()).toEqual({
    ok: false,
    error:
      'This merge request changed since you loaded it. Refresh and review the latest commits before merging.'
  })
  expect(server.merged).toBeNull()

  server.head = REVIEWED
  expect(await rebaseAndMerge()).toEqual({ ok: true })
  expect(server.merged).toBe(REVIEWED)
})

it('keeps every commit when the user chose merge or rebase and the merge request has squash on', async () => {
  for (const method of ['merge', 'rebase'] as const) {
    Object.assign(server, { squash: true, merged: null, landed: null })
    expect(await mergeWith(method)).toEqual({ ok: true })
    expect(server.landed).toBe('every commit')
  }

  Object.assign(server, { squash: true, merged: null, landed: null })
  expect(await mergeWith(undefined)).toEqual({ ok: true })
  expect(server.landed).toBe('one squashed commit')
})

it('follows a project that requires squashing and leaves the option on', async () => {
  Object.assign(server, { squash: true, squashRequired: true })
  expect(await mergeWith('merge')).toEqual({ ok: true })
  expect(server.landed).toBe('one squashed commit')
  expect(server.squash).toBe(true)
})

it('puts the squash option back when GitLab refuses the merge', async () => {
  Object.assign(server, { squash: true, refuseMerge: true })
  expect(await mergeWith('merge')).toEqual({ ok: false, error: '405 Method Not Allowed' })
  expect(server.squash).toBe(true)
})
