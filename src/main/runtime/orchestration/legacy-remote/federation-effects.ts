export type FederationEffect = {
  kind: 'worktree' | 'terminal' | 'setup' | 'dispatch_input'
  action?: string
  role?: string
  id?: string
  /** The bound worktree's stable instance UUID captured at worker-start time. */
  instanceId?: string
  /** A created worktree's name. */
  name?: string
  state?: string
  tabId?: string
  leafId?: string
  requested?: string
  effective?: string
  source?: string
  hookFound?: boolean
  startupPolicy?: string
  terminalId?: string
}

export function reusedFederationWorktreeEffects(worktree: {
  id: string
  instanceId?: string
}): FederationEffect[] {
  return [
    {
      kind: 'worktree',
      action: 'reused',
      id: worktree.id,
      ...(worktree.instanceId ? { instanceId: worktree.instanceId } : {})
    },
    { kind: 'setup', action: 'not_applicable', state: 'not_applicable' }
  ]
}

export function appendFederationTerminalEffects(
  effects: FederationEffect[],
  terminals: { handle: string; title: string | null; tabId?: string; leafId?: string }[],
  agentHandle: string,
  setupHandle?: string
): void {
  for (const terminal of terminals) {
    effects.push({
      kind: 'terminal',
      role:
        terminal.handle === agentHandle
          ? 'agent'
          : terminal.handle === setupHandle
            ? 'setup'
            : 'configured_tab',
      // Agent-first creation made every listed terminal; lifecycle verbs do not distinguish agent roles.
      action: 'created',
      id: terminal.handle,
      tabId: terminal.tabId,
      leafId: terminal.leafId
    })
  }
}

export function appendFederationSetupEffect(
  effects: FederationEffect[],
  setup: {
    requested: string
    effective: string
    source: string
    hookFound: boolean
    startupPolicy: string
    state: string
  }
): void {
  const setupTerminal = effects.find(
    (effect) => effect.kind === 'terminal' && effect.role === 'setup'
  )
  effects.push({
    kind: 'setup',
    action: setup.requested,
    ...setup,
    terminalId: setupTerminal?.id
  })
}

export function isFederationResidualEffect(effect: FederationEffect): boolean {
  return Boolean(effect.action?.startsWith('created') || effect.action === 'reused_agent_terminal')
}

export function isFederationEffectUnknown(error: unknown, stage: string): boolean {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : ''
  if (code === 'operation_unknown') {
    return true
  }
  if (!['worktree_create', 'terminal_create', 'dispatch_input'].includes(stage)) {
    return false
  }
  const message = error instanceof Error ? error.message : String(error)
  return /connection|disconnect|timed?\s*out|runtime changed|outcome unknown/i.test(message)
}
