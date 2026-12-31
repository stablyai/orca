import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { readLocalPtyForegroundCommandLine } from '../../terminal/lifecycle/local-pty-foreground-command-line'
import { RuntimePtyForegroundAgent } from '../../terminal/lifecycle/runtime-pty-foreground-agent'
import { OpenCodeRunLifetimeStatus } from '../../terminal/output/opencode-run-lifetime-status'
import { ReattachedAgentStatus } from '../../terminal/output/reattached-agent-status'
import { TerminalScreenIdle } from '../../terminal/output/terminal-screen-idle'
import { LaunchedAgentForegrounds } from '../../terminal/wait/launched-agent-foregrounds'
import type { PaneAgentsDeps } from './pane-agents-contract'
import { readPasteMode } from './pane-screen-claims'

/** Tells an agent's start, rest and end from the process and screen in its terminal. */
export function createPaneAgentDetection({
  host,
  records,
  ptyHost,
  output,
  screens,
  input,
  mail,
  tabs,
  ingestion
}: PaneAgentsDeps) {
  const getPty = (ptyId: string) => records.ptysById.get(ptyId)

  const ptyForegroundAgent = new RuntimePtyForegroundAgent({
    getController: () => ptyHost.ptyController,
    getPty: (ptyId) => getPty(ptyId) ?? null,
    touchSnapshot: (ptyId) => tabs().touchMobileSessionSnapshotsForPty(ptyId),
    releaseScreenIdle: (ptyId, inFront) => input().releaseScreenIdle(ptyId, inFront),
    pendingAttach: (ptyId) => ptyHost.mainDaemonAttachments.pending(ptyId),
    takesPaste: async (ptyId) => {
      await screens.headlessTerminals.get(ptyId)?.writeChain
      return readPasteMode({ output, screens }, ptyId)
    },
    finishDelayedSnapshot: (ptyId, changed) => {
      if (tabs().mobileSessionTabListeners.size > 0) {
        tabs().agentStatusHeartbeat.observeSemanticTitle(ptyId)
      }
      if (!changed) {
        tabs().touchMobileSessionSnapshotsForPty(ptyId)
      }
    }
  })

  const openCodeRunLifetime = new OpenCodeRunLifetimeStatus({
    isStopping: (ptyId) =>
      records.intentionalPtyStops
        .claimExit(ptyId, getPty(ptyId)?.incarnationId)
        .includes('reversible'),
    isObservablePty: (ptyId) => {
      const pty = getPty(ptyId)
      // An SSH or WSL foreground belongs to the other machine, not to a process here.
      return (
        !!pty && !pty.connectionId && !pty.wslDistro && ptyHost.wslDistroOf(ptyId) === undefined
      )
    },
    isStatusEnabled: (agent) =>
      isAgentStatusHooksEnabledForAgent(host.store?.getSettings?.(), agent),
    readForegroundProcessName: async (ptyId) => {
      const read = await ptyForegroundAgent.read(ptyId)
      return read?.available ? read.process : null
    },
    readForegroundCommandLine: (ptyId, foregroundProcess) =>
      readLocalPtyForegroundCommandLine(ptyId, foregroundProcess),
    // The window drops an unchanged status row when the command finishes, so Done goes out after that fact.
    publish: (ptyId, payload, yieldsToHookSince) =>
      output.terminalSideEffects.runAfterPending(ptyId, () =>
        output.emitTerminalAgentStatusEvents(
          ptyId,
          { payloads: [payload] },
          { origin: 'process', yieldsToHookSince }
        )
      ),
    now: () => Date.now()
  })

  const screenIdle = new TerminalScreenIdle({
    getPty,
    isHandingMailTo: (ptyId) =>
      mail().orchestrationMailboxPointerDelivery.hasFlight(ptyId) ||
      mail().orchestrationMailboxDeliveryTarget.isProbing(ptyId),
    reapplyTitleStatus: (ptyId, title) => {
      const statusOnly = { statusOnly: true }
      if (ingestion().applyTrackedPtyTitle(ptyId, title, title, undefined, statusOnly)) {
        tabs().touchMobileSessionSnapshotsForPty(ptyId)
      }
    }
  })

  const reattachedAgentStatus = new ReattachedAgentStatus(
    {
      getPty,
      getModel: (ptyId) => screens.headlessTerminals.get(ptyId),
      getLifecycleGeneration: (ptyId) => records.ptyGenerations.of(ptyId),
      collectPaneKeys: (ptyId) => records.collectAgentStatusPaneKeysForPty(ptyId),
      identifyForeground: (ptyId) => ptyForegroundAgent.identifyForeground(ptyId),
      isRetainedFrameProven: (ptyId, agent) => output.isRetainedFrameProven(ptyId, agent),
      requestRepaint: (ptyId) => ptyHost.ptyController?.requestRepaint?.(ptyId),
      applyStatus: (ptyId, title, status) =>
        ingestion().applyTrackedPtyTitle(ptyId, title, title, undefined, {
          statusOnly: true,
          status
        })
    },
    screens.terminalScreens
  )

  const launchedAgentForegrounds = new LaunchedAgentForegrounds(
    {
      getPty,
      getPtyController: () => ptyHost.ptyController,
      getOutputSequence: (ptyId) => output.getPtyOutputSequence(ptyId),
      getLifecycleGeneration: (ptyId) => records.ptyGenerations.of(ptyId)
    },
    reattachedAgentStatus
  )

  return {
    ptyForegroundAgent,
    openCodeRunLifetime,
    screenIdle,
    reattachedAgentStatus,
    launchedAgentForegrounds
  }
}

export type PaneAgentDetection = ReturnType<typeof createPaneAgentDetection>
