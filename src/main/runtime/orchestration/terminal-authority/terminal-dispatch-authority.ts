import { createHash } from 'node:crypto'
import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { RuntimeOrchestrationDeps } from '../runtime-orchestration-contract'
import type { OrchestrationCompatibilityTerminalAuthority } from './orchestration-compatibility-authority'
import { resolveStructuredWorkerAuthority } from './structured-sessions/structured-worker-authority'
import { orchestrationHostScopeOf } from './verify-orchestration-compatibility-caller'

type AuthorityDeps = Pick<RuntimeOrchestrationDeps, 'host' | 'records'>

/** Which running process a handle speaks for in orchestration; null when it names none this host can prove. */
export function readTerminalDispatchAuthority(
  { host, records }: AuthorityDeps,
  db: OrchestrationDb | null,
  terminalHandle: string,
  context?: TerminalIdentityReadContext
): OrchestrationCompatibilityTerminalAuthority | null {
  const structured = resolveStructuredWorkerAuthority(terminalHandle, db, context?.structured)
  if (structured) {
    const { worktreeId, processIncarnation, paneKey, hostScope } = structured.identity
    return {
      runtimeId: host.runtimeId,
      terminalHandle,
      // Empty PTY/token prevent restored-receipt fallback from granting hook attestation to a structured session with no PTY or launch secret.
      ptyId: '',
      worktreeId,
      processIncarnation,
      paneKey,
      launchTokenHash: null,
      hostScope
    }
  }
  const pty = connectedPtyOf(records(), terminalHandle, context)
  const hostScope = pty && orchestrationHostScopeOf(pty)
  if (!hostScope) {
    return null
  }
  return {
    runtimeId: host.runtimeId,
    terminalHandle,
    ptyId: pty.ptyId,
    worktreeId: pty.worktreeId,
    processIncarnation: records().getTerminalProcessIncarnation(terminalHandle, context),
    paneKey: (context ? context.paneOf(pty) : records().paneOfPty(pty)).paneKey,
    launchTokenHash: pty.launchToken
      ? createHash('sha256').update(pty.launchToken).digest('hex')
      : null,
    hostScope
  }
}

function connectedPtyOf(
  records: ReturnType<AuthorityDeps['records']>,
  terminalHandle: string,
  context?: TerminalIdentityReadContext
): RuntimePtyWorktreeRecord | null {
  let ptyId: string | null
  try {
    ptyId =
      records.getLivePtyForHandle(terminalHandle, context)?.pty.ptyId ??
      records.resolveLiveLeafForHandle(terminalHandle)?.ptyId ??
      null
  } catch {
    return null
  }
  const pty = ptyId ? records.ptysById.get(ptyId) : undefined
  return pty?.connected ? pty : null
}
