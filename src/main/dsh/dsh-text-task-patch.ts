export const DSH_LEAF_TOOL_IDS: readonly string[] = [
  'tool-bash',
  'tool-pwsh',
  'tool-jobs',
  'tool-fs',
  'tool-fs-search',
  'tool-skill',
  'tool-web',
  'tool-todo',
  'tool-goal',
  'tool-subagent',
  'tool-subagent-fork',
  'tool-subagent-control',
  'tool-agent-team',
  'tool-workflow'
]

/** Isolates DSH persistence, storage, telemetry, and optional hooks/tools inside a disposable folder. */
export function buildDshTextTaskIsolationPatch(options: {
  rootDirectory: string
  disableAgentHooks?: boolean
  disableTools?: boolean
}): Record<string, unknown>[] {
  return [
    { id: 'session-persistence-jsonl', config: { root: `${options.rootDirectory}/sessions` } },
    { id: 'session-query-sqlite', disabled: true },
    { id: 'storage-json', config: { root: `${options.rootDirectory}/storages` } },
    { id: 'attachment-local', config: { dshHome: `${options.rootDirectory}/att` } },
    { id: 'session-telemetry-otel', disabled: true },
    ...(options.disableAgentHooks ? [{ id: 'orca-agent-hooks', disabled: true }] : []),
    ...(options.disableTools ? DSH_LEAF_TOOL_IDS.map((id) => ({ id, disabled: true })) : [])
  ]
}

export function buildDshToolsGuardModule(options: {
  allowReadOnly: boolean
  provideName: string
  denialMessage: string
}): string {
  const denialLiteral = JSON.stringify(options.denialMessage)
  const guardExpr = options.allowReadOnly
    ? `(exec) => (exec.name === 'read' ? undefined : ${denialLiteral})`
    : `() => ${denialLiteral}`
  return [
    "export const inject = ['tools']",
    'export function apply(ctx) {',
    `  ctx.tools.guard(${guardExpr})`,
    `  ctx.provide(${JSON.stringify(options.provideName)}, Object.freeze({}))`,
    '}',
    ''
  ].join('\n')
}
