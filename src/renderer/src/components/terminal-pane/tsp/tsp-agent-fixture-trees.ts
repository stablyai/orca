// omp subagent and todo trees (shapes captured from omp 19.8's native document) for fixtures and element tests.
import type { TspFixtureNode } from './TspStaticTree'

export const TSP_AGENTS_TREE: TspFixtureNode = {
  id: 'task',
  k: 'tool',
  p: {
    name: 'task',
    title: 'Task',
    target: '3 agents',
    targetKind: 'text',
    status: 'running',
    age: 48_000,
    intent: 'Auditing median usage',
    frame: 'card',
    collapsible: true,
    collapsed: false,
    preview: 'none'
  },
  c: [
    {
      id: 'agent-audit',
      k: 'agent',
      p: {
        name: 'MedianAudit',
        agent: 'scout',
        task: 'Find every caller and test of fleetlab.mathx.median',
        status: 'running',
        model: 'claude-opus-5-5',
        thinking: 'thinkingHigh',
        tool: { name: 'grep', intent: 'Searching median callers', age: 2300 },
        stats: { tools: 7, tokens: 18_400, cost: 0.12, done: 0.45, age: 31_000 },
        badges: [{ text: 'read-only', tone: 'muted' }],
        collapsible: true,
        collapsed: true
      },
      c: [{ id: 'agent-audit.md', k: 'md', p: { text: 'Report all call sites of `median`.' } }]
    },
    {
      id: 'agent-docs',
      k: 'agent',
      p: {
        name: 'DocsCheck',
        agent: 'task',
        task: 'Check README wording for median',
        status: 'done',
        model: 'claude-sonnet-5',
        stats: { tools: 3, tokens: 6_200, cost: 0.03, took: 12_400 }
      }
    },
    {
      id: 'agent-bench',
      k: 'agent',
      p: {
        name: 'BenchRun',
        agent: 'task',
        task: 'Benchmark median on 1M floats',
        status: 'failed',
        retry: { attempt: 2, max: 3, age: 1000, delay: 8000, error: '529 overloaded' },
        stats: { tools: 1, took: 4200 }
      }
    },
    {
      id: 'agent-nested',
      k: 'agent',
      p: {
        name: 'BenchRun.1',
        agent: 'scout',
        task: 'Collect timings',
        status: 'pending',
        depth: 1
      }
    }
  ]
}

export const TSP_CHECKLIST_TREE: TspFixtureNode = {
  id: 'todo',
  k: 'checklist',
  p: {
    mode: 'full',
    phases: [
      {
        id: 'p1',
        title: 'Reproduce',
        collapsed: true,
        items: [
          { id: 'i1', text: 'Add even-length median test', status: 'done' },
          { id: 'i2', text: 'Run suite and see it fail', status: 'done' }
        ]
      },
      {
        id: 'p2',
        title: 'Fix',
        items: [
          { id: 'i3', text: 'Return the mean of the two middle values', status: 'active' },
          { id: 'i4', text: 'Handle empty input', status: 'dropped' },
          {
            id: 'i5',
            text: 'Push the branch',
            status: 'blocked',
            note: 'Waiting for push approval'
          },
          { id: 'i6', text: 'Report to the coordinator', status: 'pending' }
        ]
      }
    ]
  }
}
