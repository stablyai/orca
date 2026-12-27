import { paneSessionPartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import {
  createLazyTerminalTabLookup,
  type TerminalTabLookup
} from '../../../persistence/restoring-sessions/pane-identity-migration'
import type { Store } from '../../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { collectLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { paneKeyPtyId } from '../../../pty/pane/key-state'
import { ptyIncarnationById } from '../../../providers/pty/ownership-state'
import { getRegisteredPtyPid } from '../../../memory/pty-registry'
import { isLocalHookConnectionId } from '../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { getProviderForPty } from '../../../providers/pty/registry'
import { inspectPtyProviderProcess } from '../../../providers/pty/process-inspection'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import { isRemoteExecutionHostPtyId } from '../../../../shared/execution-host/remote-execution-host-pty-id'
import {
  confirmRootShellAloneFromProcessTable,
  paneAgentProcess
} from '../../../runtime/terminal/lifecycle/run-terminal-shell-alone'
import { readLocalPtyForegroundCommandLine } from '../../../runtime/terminal/lifecycle/local-pty-foreground-command-line'
import { heldLaunchToken } from '../../../runtime/terminal/launch/launch-evidence'

// Startup asks once per saved row; a session is replaced on every change, never edited in place.
const tabLookupBySession = new WeakMap<WorkspaceSessionState, TerminalTabLookup>()

function terminalTabLookupFor(session: WorkspaceSessionState): TerminalTabLookup {
  let lookup = tabLookupBySession.get(session)
  if (!lookup) {
    lookup = createLazyTerminalTabLookup(session)
    tabLookupBySession.set(session, lookup)
  }
  return lookup
}

export function isTerminalPanePlaced(
  store: Pick<Store, 'getWorkspaceSession'> | undefined,
  row: { paneKey: string; worktreeId?: string; connectionId?: string | null }
): boolean | undefined {
  if (!store || !row.worktreeId) {
    return undefined
  }
  const parsed = parsePaneKey(row.paneKey)
  if (!parsed) {
    return false
  }
  const session = store.getWorkspaceSession(
    paneSessionPartition(
      row.worktreeId,
      isLocalHookConnectionId(row.connectionId ?? null) ? null : row.connectionId
    )
  )
  const root = session.terminalLayoutsByTabId?.[parsed.tabId]?.root
  if (root && !collectLeafIds(root).includes(parsed.leafId)) {
    return false
  }
  // By tab, not row.worktreeId: a workspace whose id changed keeps its tabs, its rows keep the old id.
  if (!terminalTabLookupFor(session).get(parsed.tabId)) {
    return false
  }
  return root ? true : undefined
}

export function bindTerminalPaneStatusLifecycle(
  runtime: OrcaRuntimeService | undefined,
  store: Store | undefined
): void {
  agentHookServer.setTerminalPaneLifecycle({
    retireSavedRecord: (paneKey, exitedAt) =>
      runtime?.parts.resume.retireExitedPaneResume(paneKey, exitedAt),
    agentExited: (paneKey) => runtime?.parts.workers.observeWorkerAgentExit(paneKey),
    modelWaitElapsed: async (paneKey, wait) =>
      (await runtime?.parts.workers.observeWorkerModelWait(paneKey, wait)) ?? false,
    confirmProcessExit: async (paneKey, agent) => {
      if (!runtime) {
        return false
      }
      try {
        const launchOf = () => {
          const { ptyId } = resolvePanePty(runtime, paneKey)
          return ptyId ? runtime.parts.launches.getLaunchStatementForPty(ptyId, agent) : null
        }
        // A typed agent holds no launch, and a shell without command marks (cmd.exe) says nothing
        // when it quits, so the proof stands on its own; a launch replaced meanwhile voids it.
        const launch = launchOf()
        return await paneShellAlone(runtime, paneKey, agent, () => launchOf() === launch)
      } catch {
        return false
      }
    },
    // Windows gives a command mark no proof against a nested shell, so the mark stands, as on main.
    confirmShellAlone: async (paneKey, agent) =>
      process.platform === 'win32' ? null : paneShellAlone(runtime, paneKey, agent),
    readForegroundCommandLine: async (paneKey, agent) => {
      try {
        const ptyId = runtime && resolvePanePty(runtime, paneKey).ptyId
        return ptyId ? await readLocalPtyForegroundCommandLine(ptyId, agent) : null
      } catch {
        return null
      }
    },
    readSavedRecord: (paneKey) => {
      try {
        const worktreeId = runtime?.getTerminalWorktreeIdForPaneKey(paneKey)
        if (!worktreeId) {
          return undefined
        }
        return runtime?.parts.sessions.getWorkspaceSessionForWorktree(worktreeId)
          ?.sleepingAgentSessionsByPaneKey?.[paneKey]
      } catch {
        return undefined
      }
    },
    ownsProcess: (paneKey, ptyId, incarnationId) => {
      const current = paneKeyPtyId.get(paneKey)
      if (current) {
        return (
          current === ptyId && (!incarnationId || ptyIncarnationById.get(current) === incarnationId)
        )
      }
      try {
        const pane = runtime?.resolveTerminalPane(paneKey)
        return pane?.ptyId === ptyId && (!incarnationId || pane.incarnationId === incarnationId)
      } catch {
        return false
      }
    },
    isStopping: (paneKey) => {
      let ptyId = paneKeyPtyId.get(paneKey)
      let incarnationId = ptyId ? ptyIncarnationById.get(ptyId) : undefined
      if (!ptyId && runtime) {
        try {
          const pane = runtime.resolveTerminalPane(paneKey)
          ptyId = pane.ptyId ?? undefined
          incarnationId = pane.incarnationId ?? undefined
        } catch {
          /* An unbound pane has no stopping process. */
        }
      }
      return (
        ptyId !== undefined &&
        (runtime?.intentionalPtyStops.claimExit(ptyId, incarnationId).includes('reversible') ??
          false)
      )
    },
    isReversibleStop: (ptyId, incarnationId) =>
      runtime?.intentionalPtyStops.claimExit(ptyId, incarnationId).includes('reversible') ?? false,
    heldLaunchToken: (paneKey) => {
      const ptyId = paneKeyPtyId.get(paneKey)
      let pty = ptyId ? runtime?.parts.records.ptysById.get(ptyId) : undefined
      if (!pty?.connected && runtime) {
        const parsed = parsePaneKey(paneKey)
        const leafPtyId = parsed
          ? runtime.parts.records.leaves.get(
              runtime.parts.records.getLeafKey(parsed.tabId, parsed.leafId)
            )?.ptyId
          : null
        pty = leafPtyId ? runtime.parts.records.ptysById.get(leafPtyId) : undefined
      }
      return pty?.connected ? heldLaunchToken(pty) : undefined
    },
    isPlaced: (row) => isTerminalPanePlaced(store, row)
  })
  agentHookServer.pruneUnplacedPanes()
}

/** A local pane's shell alone holds its PTY, and the pane still runs that PTY afterwards; null on
 *  a remote host, which reports no process tree to main. */
/** The pane's PTY from the spawn-time index, else the runtime's pane search. */
function resolvePanePty(
  runtime: OrcaRuntimeService,
  paneKey: string
): { ptyId: string | null; incarnationId: string | null } {
  const ptyId = paneKeyPtyId.get(paneKey)
  if (ptyId) {
    return { ptyId, incarnationId: ptyIncarnationById.get(ptyId) ?? null }
  }
  const pane = runtime.resolveTerminalPane(paneKey)
  return { ptyId: pane.ptyId ?? null, incarnationId: pane.incarnationId ?? null }
}

async function paneShellAlone(
  runtime: OrcaRuntimeService | undefined,
  paneKey: string,
  agent: string | undefined,
  stillCurrent: () => boolean = () => true
): Promise<boolean | null> {
  if (!runtime) {
    return false
  }
  try {
    const pane = resolvePanePty(runtime, paneKey)
    if (!pane.ptyId) {
      return false
    }
    if (isRemoteExecutionHostPtyId(pane.ptyId)) {
      return null
    }
    // Input during the proof (desktop, CLI or mobile) may start the next agent (`codex resume`)
    // after the table was read; run facts skip a terminal's automatic query replies.
    const inputStamp = (ptyId: string): number | null =>
      runtime.terminalRunFacts.readLastInputAt(ptyId)
    const inputBefore = inputStamp(pane.ptyId)
    const shellAlone = await confirmShellAlone(pane.ptyId, pane.incarnationId ?? undefined, agent)
    const current = resolvePanePty(runtime, paneKey)
    return (
      shellAlone &&
      inputStamp(pane.ptyId) === inputBefore &&
      current.ptyId === pane.ptyId &&
      current.incarnationId === pane.incarnationId &&
      stillCurrent()
    )
  } catch {
    return false
  }
}

/** The shell alone holds the PTY, with the pane's agent gone from beneath it. POSIX reads the
 *  PTY's root shell from a fresh process table, local or daemon alike: only that read rules out
 *  the pane's agent while tolerating other stopped jobs, and older daemons answer shell ownership
 *  from prompt marks alone. Windows shells stop no jobs, so the host's job census
 *  finding no child beside a shell foreground suffices there. Never fall back to a foreground
 *  name, which a live unrecognized agent shares. */
async function confirmShellAlone(
  ptyId: string,
  incarnationId?: string,
  agent?: string
): Promise<boolean | null> {
  const provider = getProviderForPty(ptyId)
  if (process.platform !== 'win32') {
    // Spawn and adoption publish the shell's PID; a host that published none (an older daemon)
    // gives no proof, so the mark stands there, as on main.
    const rootPid = getRegisteredPtyPid(ptyId)
    return rootPid
      ? confirmRootShellAloneFromProcessTable(rootPid, { paneAgent: paneAgentProcess(agent) })
      : null
  }
  if ((await provider.confirmShellForeground?.(ptyId)) === true) {
    return true
  }
  const inspection = await inspectPtyProviderProcess(provider, ptyId, {
    scanChildProcesses: true,
    ...(incarnationId ? { expectedIncarnationId: incarnationId } : {})
  })
  return (
    inspection.childProcessEvidence === 'no-children' &&
    typeof inspection.foregroundProcess === 'string' &&
    isShellProcess(inspection.foregroundProcess)
  )
}
