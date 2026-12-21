import { expect, it, vi } from 'vitest'
import {
  createAgentStatusExtensionHarness,
  type AgentStatusExtensionHarness
} from './agent-status-extension-test-harness'

type PostedSubagent = {
  id: string
  state: string
  startedAt: number
  agentType?: string
  description?: string
  transcriptPath?: string
}

function latestPostedSubagents(harness: AgentStatusExtensionHarness): PostedSubagent[] | undefined {
  const call = harness.fetchMock.mock.calls.at(-1)
  if (!call) {
    return undefined
  }
  const body: { payload: { subagents?: PostedSubagent[] } } = JSON.parse(String(call[1]?.body))
  return body.payload.subagents
}

it('publishes transcriptPath from OMP lifecycle sessionFile and AgentRegistry fallback', async () => {
  const registryEntries = new Map<string, { sessionFile?: string }>([
    ['task-registry', { sessionFile: '/tmp/omp/sess/task-registry.jsonl' }]
  ])
  const harness = createAgentStatusExtensionHarness({
    kind: 'omp',
    ompModule: {
      AgentRegistry: {
        global: () => ({
          get: (id: string) => registryEntries.get(id)
        })
      }
    }
  })

  await harness.callHook('agent_start')
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'task-direct',
    status: 'started',
    agent: 'explore',
    description: 'Inspect roster',
    sessionFile: '/tmp/omp/sess/task-direct.jsonl'
  })
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'task-registry',
    status: 'started',
    agent: 'reviewer'
  })
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'task-late',
    status: 'started',
    agent: 'builder'
  })

  registryEntries.set('task-late', { sessionFile: '/tmp/omp/sess/task-late.jsonl' })
  await harness.callHook('tool_call', { toolName: 'read', input: {} })

  await vi.waitFor(() =>
    expect(latestPostedSubagents(harness)).toEqual([
      expect.objectContaining({
        id: 'task-direct',
        agentType: 'explore',
        description: 'Inspect roster',
        transcriptPath: '/tmp/omp/sess/task-direct.jsonl'
      }),
      expect.objectContaining({
        id: 'task-registry',
        agentType: 'reviewer',
        transcriptPath: '/tmp/omp/sess/task-registry.jsonl'
      }),
      expect.objectContaining({
        id: 'task-late',
        agentType: 'builder',
        transcriptPath: '/tmp/omp/sess/task-late.jsonl'
      })
    ])
  )

  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'task-late',
    status: 'started',
    sessionFile: '/tmp/omp/sess/task-late-woken.jsonl'
  })

  await vi.waitFor(() =>
    expect(latestPostedSubagents(harness)?.find((row) => row.id === 'task-late')).toMatchObject({
      id: 'task-late',
      transcriptPath: '/tmp/omp/sess/task-late-woken.jsonl'
    })
  )
})

it('omits unsafe, relative, or non-jsonl sessionFile paths while still publishing the child row', async () => {
  const harness = createAgentStatusExtensionHarness({ kind: 'omp' })

  await harness.callHook('agent_start')
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'traversal',
    status: 'started',
    sessionFile: '/tmp/omp/../secret.jsonl'
  })
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'relative',
    status: 'started',
    sessionFile: '../secret.jsonl'
  })
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'wrong-ext',
    status: 'started',
    sessionFile: '/tmp/omp/notes.md'
  })
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'nul-byte',
    status: 'started',
    sessionFile: '/tmp/omp/bad\0.jsonl'
  })
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'win-traversal',
    status: 'started',
    sessionFile: 'C:\\tmp\\..\\secret.jsonl'
  })
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'posix-backslash',
    status: 'started',
    sessionFile: '/tmp/team\\..\\cache/child.jsonl'
  })

  await vi.waitFor(() =>
    expect(latestPostedSubagents(harness)?.map((row) => row.id)).toEqual([
      'traversal',
      'relative',
      'wrong-ext',
      'nul-byte',
      'win-traversal',
      'posix-backslash'
    ])
  )
  for (const row of latestPostedSubagents(harness) ?? []) {
    if (row.id === 'posix-backslash') {
      expect(row.transcriptPath).toBe('/tmp/team\\..\\cache/child.jsonl')
    } else {
      expect(row).not.toHaveProperty('transcriptPath')
    }
  }
})

it('reserves byte budget for all active base rows before attaching earlier transcriptPaths', async () => {
  const harness = createAgentStatusExtensionHarness({ kind: 'omp' })
  const longPath = `/tmp/${'a'.repeat(940)}/task-long-first.jsonl`

  await harness.callHook('agent_start')
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'task-long-first',
    status: 'started',
    sessionFile: longPath
  })
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'task-second',
    status: 'started',
    sessionFile: '/tmp/omp/task-second.jsonl'
  })
  await harness.callHook('before_agent_start', { prompt: 'p'.repeat(499_300) })

  await vi.waitFor(() =>
    expect(latestPostedSubagents(harness)?.map((row) => row.id)).toEqual([
      'task-long-first',
      'task-second'
    ])
  )
  expect(latestPostedSubagents(harness)?.[0]).not.toHaveProperty('transcriptPath')
  expect(latestPostedSubagents(harness)?.[1]?.transcriptPath).toBe('/tmp/omp/task-second.jsonl')
})

it('drops oversized transcriptPath under the hook byte budget before dropping active child rows', async () => {
  const harness = createAgentStatusExtensionHarness({ kind: 'omp' })
  const longPath = `/tmp/${'a'.repeat(940)}/task-long.jsonl`

  await harness.callHook('agent_start')
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'task-short',
    status: 'started',
    sessionFile: '/tmp/omp/task-short.jsonl'
  })
  harness.emitPiEvent('task:subagent:lifecycle', {
    id: 'task-long',
    status: 'started',
    sessionFile: longPath
  })
  await harness.callHook('before_agent_start', { prompt: 'p'.repeat(499_300) })

  await vi.waitFor(() =>
    expect(latestPostedSubagents(harness)).toEqual([
      expect.objectContaining({
        id: 'task-short',
        transcriptPath: '/tmp/omp/task-short.jsonl'
      }),
      expect.objectContaining({
        id: 'task-long'
      })
    ])
  )
  expect(latestPostedSubagents(harness)?.at(1)).not.toHaveProperty('transcriptPath')
})
