import { describe, expect, it, vi } from 'vitest'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'

// An empty selector used to read as "flag omitted": --parent created a root item, --worktree started
// the worker in the caller's workspace, and --on started it on this machine.
function clientWithSpy() {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async () => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'rt' },
    result: {}
  }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return { client, call }
}

const mutations = ['linear.issueCreate', 'orchestration.taskCreate', 'orchestration.workerStart']

describe('empty selector flags', () => {
  it.each([
    ['linear create', 'parent', ['linear', 'create'], [['title', 'Follow-up']]],
    ['orchestration task-create', 'parent', ['orchestration', 'task-create'], [['spec', 'x']]],
    ['orchestration worker-start', 'parent', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['orchestration worker-start', 'worktree', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['orchestration worker-start', 'on', ['orchestration', 'worker-start'], [['spec', 'x']]]
  ] as const)('%s rejects an empty --%s', async (_name, flag, path, base) => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([...base, [flag, '']])
    await expect(dispatch([...path], { flags, client, cwd: '/tmp', json: true })).rejects.toThrow(
      `Missing value for --${flag}`
    )
    expect(call.mock.calls.filter(([method]) => mutations.includes(method))).toEqual([])
  })
})
