import { toSshExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import { isTerminalHandle } from '#shared/terminal/terminal-handle-prefix'
import { readCreatedWorktreeEffect } from '../../terminal-authority/release/terminal-less-worker-release'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { parseWorkerTerminalPriorOwnerIds } from '../pane-key-match'
import {
  readWorkerTerminalRows,
  readWorkerWorktreeUseRows
} from '../worker-dispatch/worker-created-worktrees'

export type InboxWorktree = {
  worktreeId: string
  hostId: ExecutionHostId
  terminalHandles: string[]
}

function matchesHost(scope: string | null, hostId: ExecutionHostId): boolean {
  const host = readWorkerTerminalHostScope(scope)
  switch (host.kind) {
    case 'local':
    case 'absent':
      return hostId === 'local'
    case 'remote':
      return host.targetId !== null
        ? toSshExecutionHostId(host.targetId) === hostId
        : hostId.startsWith('runtime:') && host.id === hostId
    case 'unreadable':
      return false
  }
}

// A restart rebinds both live handles, but the start effects still name the agent that sent the mail.
function originalAgentHandle(effectsJson: string): string | null {
  let effects: unknown
  try {
    effects = JSON.parse(effectsJson)
  } catch {
    return null
  }
  for (const effect of Array.isArray(effects) ? effects : []) {
    if (
      effect?.kind === 'terminal' &&
      effect.role === 'agent' &&
      (effect.action === 'created' || effect.action === 'reused') &&
      typeof effect.id === 'string' &&
      isTerminalHandle(effect.id)
    ) {
      return effect.id
    }
  }
  return null
}

/** Worker mail outlives the terminal. A Run can span many worktrees, so never add its mailbox. */
export function inboxWorktreeHandles(
  db: OrchestrationDbConnection,
  { worktreeId, hostId, terminalHandles }: InboxWorktree
): string[] {
  const handles = new Set(terminalHandles)
  const workers = readWorkerWorktreeUseRows(db, [worktreeId])
  const startedHere = new Set(workers.map((worker) => worker.dispatch_id))
  const terminals = readWorkerTerminalRows(db, [worktreeId], workers)
  const recorded = new Set<string>()
  for (const terminal of terminals) {
    const owners = [
      terminal.origin_dispatch_id,
      terminal.owner_dispatch_id,
      ...(parseWorkerTerminalPriorOwnerIds(terminal.prior_owner_dispatch_ids) ?? [])
    ]
    const onHost = matchesHost(terminal.host_scope, hostId)
    const filedHere = terminal.worktree_id === worktreeId || terminal.worktree_id === null
    if (onHost && filedHere) {
      handles.add(terminal.terminal_handle)
    }
    // Moving the pane changes the resource's workspace. Earlier owners keep their original
    // dispatch history, but the resource still establishes the host for scope-less dispatches.
    for (const id of owners) {
      recorded.add(id)
      if (onHost && (filedHere || startedHere.has(id))) {
        handles.add(`dispatch:${id}`)
      }
    }
  }
  for (const worker of workers) {
    const address = `dispatch:${worker.dispatch_id}`
    if (!recorded.has(worker.dispatch_id)) {
      const effect = readCreatedWorktreeEffect(worker.effects, worktreeId)
      if (matchesHost(effect?.hostScope ?? worker.host_scope, hostId)) {
        handles.add(address)
      }
    }
    // A handoff can replace the resource's handle. Keep the original worker's mail too.
    if (handles.has(address) && worker.terminal_handle) {
      handles.add(worker.terminal_handle)
      const original = originalAgentHandle(worker.effects)
      if (original) {
        handles.add(original)
      }
    }
  }
  // A dispatch assigned directly to an existing terminal has no worker_dispatches row.
  if (terminalHandles.length) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both fields come from dispatch_contexts.
    const assigned = db.db
      .prepare(
        `SELECT d.id, d.host_scope FROM json_each(?) AS terminal
       CROSS JOIN dispatch_contexts AS d ON d.assignee_handle = terminal.value
       WHERE NOT EXISTS (SELECT 1 FROM worker_dispatches w WHERE w.dispatch_id = d.id)
         AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id)`
      )
      .iterate(JSON.stringify(terminalHandles)) as Iterable<{
      id: string
      host_scope: string | null
    }>
    for (const row of assigned) {
      // Direct dispatches may lack a scope. Their live assignee already matched the host.
      if (!row.host_scope || matchesHost(row.host_scope, hostId)) {
        handles.add(`dispatch:${row.id}`)
      }
    }
  }
  return [...handles]
}
