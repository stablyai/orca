// `subagents:*` children run inside Pi, name the agent in `type` and report a stopped run as failed.
export const subagentsEventFamilyLines = [
  'function forwardSubagentsFamily<T>(on: (name: string, handler: (event: unknown) => void) => T, handle: (event: unknown, status: string) => void): T[] {',
  "  return ['started', 'completed', 'failed'].map((status) => on('subagents:' + status, (event) => {",
  "    if (!event || typeof event !== 'object') return",
  '    const child = event as { id?: unknown; type?: unknown; description?: unknown; status?: unknown }',
  "    const stopped = child.status === 'stopped' || child.status === 'aborted'",
  "    handle({ id: child.id, agent: child.type, description: child.description, inProcess: true }, status === 'failed' && stopped ? 'aborted' : status)",
  '  }))',
  '}',
  ''
]
