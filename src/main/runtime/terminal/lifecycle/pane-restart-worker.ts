import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { readReplacedWorkerRestartClaim } from '../../orchestration/db/worker-dispatch/worker-restart-resume'
import type { PaneRestartOwner } from '../../orchestration/workers/restart-resume/restart-resume-holds'
import type { TerminalWorkerRestartResume } from '../../orchestration/workers/restart-resume/terminal-worker-restart-resume'

type Host = {
  db: () => OrchestrationDb | null
  handle: (ptyId: string) => string | undefined
  process: (ptyId: string) => string | null
  replayAgentExit: () => void
  resume: TerminalWorkerRestartResume
  hold: (owner: PaneRestartOwner) => (() => void) | null | undefined
}

export function paneDispatch(
  db: OrchestrationDb | null,
  handle: string | undefined,
  paneKey: string
) {
  return handle
    ? db?.dispatchLookup.getActiveDispatchForTerminal(handle, paneKey)
    : db?.dispatchLookup.getActiveDispatchForPane(paneKey)
}

// A failed lookup may only be treated as absent while no assignment is known.
function readAssignment<T>(read: () => T) {
  try {
    return read() ?? null
  } catch {
    return undefined
  }
}

/** Capture before the first await. Only this hold's verified rebind may advance the generation. */
export function capturePaneRestartWorker(host: Host, pane: AutomaticSwitchTerminalPane) {
  const { pty, paneKey, session, agent } = pane
  const db = host.db()
  const read = (id: string) =>
    readAssignment(() => paneDispatch(host.db(), host.handle(id), paneKey))
  const readRemote = () =>
    readAssignment(() => host.db()?.remoteStops.findActiveRemoteAttachmentForPane(paneKey))
  const remote = readRemote()
  const expected = read(pty.ptyId)
  const lost = pty.incarnationId && `${pty.ptyId}:${pty.incarnationId}`
  let created: string | undefined
  let rollback: (() => void) | null | undefined
  let observed: string | undefined
  let bound: boolean | undefined
  let finished = false
  let resumed: string | undefined
  let createdProcess: string | undefined
  let sameAccount: (() => boolean) | undefined
  const ready = expected ? Promise.withResolvers<boolean>() : undefined
  const current = (successor?: string) => {
    const id = successor ?? pty.ptyId
    if (!expected) {
      // Opening a database after capture cannot establish that the assignment changed.
      return !db || (!remote && !readRemote() && !read(id))
    }
    if (remote !== null || readRemote() !== null) {
      return false
    }
    const dispatch = read(id)
    if (
      !db ||
      db !== host.db() ||
      !lost ||
      !session ||
      dispatch?.id !== expected.id ||
      dispatch.capability_revoked_at ||
      !dispatch.assignee_pane_key ||
      !isEquivalentPaneKey(dispatch.assignee_pane_key, paneKey) ||
      dispatch.consumer_generation !== expected.consumer_generation + (successor ? 1 : 0) ||
      dispatch.process_incarnation !== (successor ? host.process(successor) : lost)
    ) {
      return false
    }
    const claim = readReplacedWorkerRestartClaim(db, expected.id)
    return (
      claim?.worktreeId === pty.worktreeId &&
      claim.session.agent === agent &&
      agentProviderSessionsEqual(agent, claim.session.providerSession, session)
    )
  }
  const owner: PaneRestartOwner = {
    exited: false,
    ownsExit() {
      const dispatch = read(pty.ptyId)
      return (
        !!expected &&
        dispatch?.id === expected.id &&
        dispatch.process_incarnation === lost &&
        dispatch.consumer_generation === expected.consumer_generation
      )
    },
    canBind(process) {
      if (!finished) {
        observed = process
        return 'pending'
      }
      return (
        !!created &&
        process === createdProcess &&
        process === host.process(created) &&
        sameAccount?.() !== false &&
        current()
      )
    },
    settled: (ok) => {
      bound = ok
      ready?.resolve(ok)
    }
  }
  const eligible = () =>
    current() &&
    (!expected || (host.process(pty.ptyId) === lost && !host.resume.isHeld(expected.id)))
  return {
    eligible,
    dispatchId: expected?.id ?? null,
    dispatched: !!expected,
    get stopStarted() {
      return !!rollback
    },
    acquire() {
      if (finished || rollback || !eligible()) {
        return false
      }
      if (!expected) {
        return true
      }
      rollback = host.hold(owner)
      if (!rollback) {
        return false
      }
      host.resume.skipContinueForHeldPane(paneKey)
      return true
    },
    assertCreate() {
      if (
        finished ||
        bound !== undefined ||
        !current() ||
        (expected && !host.resume.isHeld(expected.id))
      ) {
        throw new Error('pane_restart_dispatch_changed')
      }
    },
    stopped() {
      owner.exited = true
      if (!db) {
        // The exit may have held a worker while the switch already owns its continuation.
        host.resume.skipContinueForHeldPane(paneKey)
      }
    },
    workerBound: ready?.promise,
    noteCreated(id: string, result: RuntimeTerminalCreate) {
      if (
        !result.agentResumeRefused &&
        !result.agentResumeUnavailable &&
        !result.isReattach &&
        (!result.launchAgent || result.launchAgent === agent) &&
        (!result.resumeProviderSession ||
          agentProviderSessionsEqual(agent, result.resumeProviderSession, session ?? undefined))
      ) {
        resumed = id
        createdProcess = result.incarnationId ? `${id}:${result.incarnationId}` : undefined
      }
    },
    assertPrompt() {
      if (
        (expected && (!bound || !created || host.process(created) !== createdProcess)) ||
        !current(created)
      ) {
        throw new Error('pane_restart_dispatch_changed')
      }
    },
    finish(stopped: boolean, replacement?: string, accountCurrent?: () => boolean) {
      if (finished) {
        return
      }
      finished = true
      sameAccount = accountCurrent
      created =
        replacement && resumed === replacement && createdProcess === host.process(replacement)
          ? replacement
          : undefined
      if (!rollback) {
        return
      }
      if (!stopped && !owner.exited) {
        rollback()
        if (owner.agentExited && owner.ownsExit() && host.process(pty.ptyId) === lost) {
          host.replayAgentExit()
        }
      } else {
        host.resume.releaseReplacedPane(paneKey, created ? session!.id : null, owner)
      }
      if (bound === undefined && created && observed && observed === host.process(created)) {
        host.resume.observePaneAgents([{ paneKey, sessionId: session!.id }])
      }
    }
  }
}

export type PaneRestartWorker = ReturnType<typeof capturePaneRestartWorker>
