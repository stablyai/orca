import { describe, expect, it, vi } from 'vitest'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'

// An empty --parent used to read as "no parent", silently creating a root item.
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

describe('empty --parent', () => {
  it.each([
    ['linear create', ['linear', 'create'], [['title', 'Follow-up']]],
    ['orchestration task-create', ['orchestration', 'task-create'], [['spec', 'do the thing']]],
    ['orchestration worker-start', ['orchestration', 'worker-start'], [['spec', 'do the thing']]]
  ] as const)('%s rejects it instead of creating a root item', async (_name, path, base) => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([...base, ['parent', '']])
    await expect(dispatch([...path], { flags, client, cwd: '/tmp', json: true })).rejects.toThrow(
      'Missing value for --parent'
    )
    expect(call.mock.calls.filter(([method]) => mutations.includes(method))).toEqual([])
  })
})
