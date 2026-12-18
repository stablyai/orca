import {
  isPaneSleepRecord,
  type SleepingAgentSessionRecord
} from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentShowResult } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toClientPaneKey } from '@/runtime/activity-marks/activity-mark-client-pane-key'

type OpenPane = NonNullable<AgentShowResult['openPane']>

/** A paired host answers in its own IDs; its terminal is mirrored here under a client tab and PTY ID. */
export function clientItemPane(pane: OpenPane, hostId: ExecutionHostId): OpenPane {
  const host = parseExecutionHostId(hostId)
  return host?.kind === 'runtime' && pane.terminalHandle
    ? {
        ...pane,
        paneKey: toClientPaneKey(pane.paneKey),
        ptyId: toRemoteRuntimePtyId(pane.terminalHandle, host.environmentId)
      }
    : pane
}

// Ask the owning main process again before switching. A /clear, move or close in flight
// invalidates the click even if a different pane now answers the same address.
export async function confirmItemSession(
  locate: () => Promise<AgentShowResult>,
  superseded: () => boolean
) {
  const first = await locate().catch(() => null)
  if (!first?.openPane || superseded()) {
    return null
  }
  const current = await locate().catch(() => null)
  return !superseded() &&
    current?.openPane &&
    current.kind === first.kind &&
    current.orcaSessionId === first.orcaSessionId &&
    current.openPane.worktreeId === first.openPane.worktreeId &&
    current.openPane.paneKey === first.openPane.paneKey &&
    current.openPane.ptyId === first.openPane.ptyId &&
    current.openPane.terminalHandle === first.openPane.terminalHandle
    ? current
    : null
}

export function itemPaneSleeping(
  records: Readonly<
    Record<string, Pick<SleepingAgentSessionRecord, 'worktreeId' | 'origin'> | undefined>
  >,
  pane: OpenPane
): boolean {
  // A live/quit recovery checkpoint is not an explicit sleep, even on the target pane.
  const record = records[pane.paneKey]
  return record?.worktreeId === pane.worktreeId && isPaneSleepRecord(record)
}

export function itemLeafLive(
  live: readonly string[] | undefined,
  bindings: Record<string, string> | undefined,
  leaf: string,
  expected: string | undefined
) {
  const pty = bindings?.[leaf]
  return !!pty && pty === expected && !!live?.includes(pty)
}

// A later visit in the same group must win, even if the user returns to the original tab.
export function itemTabChanged(
  group: string | null,
  groups: readonly { id: string; activeTabId: string | null }[] | undefined
) {
  const selected = (rows: typeof groups) => rows?.find((row) => row.id === group)?.activeTabId
  const original = selected(groups)
  return (current: typeof groups) => selected(current) !== original
}
