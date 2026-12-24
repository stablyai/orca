/** Keep mounted-pane bell/title/completion/PR-link policy active while parking unmounts TerminalPane. */
import { resolveTerminalNotificationOwner } from '@/attention/notification-subject-owner'
import type { NotificationWorkspaceOwner } from '../../../../../../shared/notifications/notification-source'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store/index'
import { createTerminalGitHubPRLinkDetector } from '../../../../../../shared/terminal/links/terminal-github-pr-link-detector'
import { createCommandCodeOutputStatusDetector } from '../../../../../../shared/agent-status/output/command-code-output-status'
import { createOsc133CommandFinishedScanner } from '../../../../../../shared/terminal/output/terminal-osc133-command-finished'
import {
  createTerminalProgressScanner,
  type TerminalProgress
} from '../../../../../../shared/terminal/output/terminal-progress'
import {
  createParkedTerminalCommandStatusPolicy,
  readInFlightCommandCodeTurn,
  resolveParkedPaneOwnerAgent
} from './parked-terminal-command-status'
import { subscribeToPtyData } from '../../pty-transport/delivery/pty-data-sidecar-subscriptions'
import { createPtyOutputProcessor } from '../../pty-transport/output/pty-output-processor'
import { isRendererHiddenPtyDeliveryGateEnabled } from '../../pty-transport/delivery/terminal-hidden-delivery-gate'
import {
  isMainTerminalSideEffectAuthorityForPty,
  registerTerminalSideEffectFactConsumer
} from '../../pty-transport/output/terminal-side-effect-facts-handler'
import { acquireHiddenRendererPtyDeliveryClaim } from '../../pty-transport/delivery/pty-renderer-delivery-claims'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  registerParkedByteWatcherOwner,
  type ActiveParkedByteWatcherCycle
} from './parked-terminal-byte-watcher-ownership'
import { createParkedTerminalSideEffectCallbacks } from './parked-terminal-side-effect-callbacks'

export type ParkedTerminalByteWatcherOptions = {
  workspaceOwner?: NotificationWorkspaceOwner
  ptyId: string
  tabId: string
  worktreeId: string
  /** Stable leaf UUID combined with tabId for cache, unread and notification attribution. */
  leafId: string
  /** Reuse the unmounted pane’s numeric title slot so stale working status cannot strand. */
  paneId: number
  /** Whether this PTY's pane was the tab's active split — only the focused split drives the tab title. */
  drivesTabTitle?: boolean
  /** Seed working state so the recreated tracker recognizes completion after park. */
  initialTitle?: string
  /** Pull main's title-only snapshot when a watcher starts before its pane ever mounted (ordinary park cycles already have a title). */
  restoreTitleOnRegister?: boolean
}

function startActiveParkedByteWatcherCycle(
  options: ParkedTerminalByteWatcherOptions,
  context: {
    promoted: boolean
    tookOverFromOtherTab: boolean
    handoffTitle?: string
    markRuntimeTitleWritten: () => void
  }
): ActiveParkedByteWatcherCycle {
  const { ptyId, tabId, worktreeId, paneId } = options
  const remoteRuntimePty = isRemoteRuntimePtyId(ptyId)
  const drivesTabTitle = options.drivesTabTitle ?? true
  const paneKey = makePaneKey(tabId, options.leafId)
  const state = useAppStore.getState()
  const workspaceOwner =
    options.workspaceOwner ??
    resolveTerminalNotificationOwner(state, worktreeId, { paneKey, ptyId }) ??
    undefined
  // Prefer the bucket’s verified live title over an incoming tab’s initialTitle; fall back to initialTitle only on non-promoted registration when the bucket has no title yet.
  const initialTitle = context.promoted
    ? context.handoffTitle
    : (context.handoffTitle ?? options.initialTitle)

  let cycleActive = true
  let stopped = false
  let detachedForHandoff = false

  const sideEffects = createParkedTerminalSideEffectCallbacks({
    ptyId,
    tabId,
    worktreeId,
    paneId,
    paneKey,
    drivesTabTitle,
    workspaceOwner,
    isCycleActive: () => cycleActive,
    markRuntimeTitleWritten: context.markRuntimeTitleWritten
  })

  // Keep store-level command policy here; foreground confirmation and input-intent inference stay with mounted panes.
  const commandStatusPolicy = createParkedTerminalCommandStatusPolicy({
    ptyId,
    worktreeId,
    tabId,
    paneId,
    paneKey
  })

  // Main-derived facts own policy under main authority; byte parsers would double-fire side effects.
  const mainSideEffectAuthority =
    !remoteRuntimePty &&
    isMainTerminalSideEffectAuthorityForPty({
      settings: state.settings,
      runtimeEnvironmentId: null
    })
  const factSideEffectAuthority = mainSideEffectAuthority || remoteRuntimePty
  const hiddenDeliveryGateActive =
    mainSideEffectAuthority && isRendererHiddenPtyDeliveryGateEnabled(state.settings)

  // Reuse live-path parsing and seed working identity for completion after park.
  const processor = factSideEffectAuthority
    ? null
    : createPtyOutputProcessor({
        ...(initialTitle !== undefined ? { initialAgentTitle: initialTitle } : {}),
        ...sideEffects.callbacks
      })
  // In byte mode, scan PR links; main-authority mode already receives them as facts.
  const observeTerminalGitHubPRLink = factSideEffectAuthority
    ? null
    : createTerminalGitHubPRLinkDetector()
  // Byte mode uses the same shared parsers as mounted panes; main mode receives equivalent facts.
  const commandFinishedScanner = factSideEffectAuthority
    ? null
    : createOsc133CommandFinishedScanner((exitCode) => {
        if (cycleActive) {
          commandStatusPolicy.onCommandFinished(exitCode)
        }
      })
  const progressScanner = factSideEffectAuthority ? null : createTerminalProgressScanner()
  const applyProgress = (progress: TerminalProgress | null): void => {
    if (cycleActive) {
      useAppStore.getState().setTerminalProgress(paneKey, progress)
    }
  }
  // Seed Command Code’s in-flight turn: the banner is gone and the recreated detector otherwise misses return to idle.
  const commandCodeOutputStatusDetector = factSideEffectAuthority
    ? null
    : createCommandCodeOutputStatusDetector({
        inFlightTurn: readInFlightCommandCodeTurn(paneKey),
        onWorking: (prompt) => {
          if (cycleActive) {
            commandStatusPolicy.onCommandCodeWorking(prompt)
          }
        },
        onDone: (prompt) => {
          if (cycleActive) {
            commandStatusPolicy.onCommandCodeDone(prompt)
          }
        }
      })
  const unregisterFactConsumer = factSideEffectAuthority
    ? registerTerminalSideEffectFactConsumer({
        ptyId,
        getOwnerAgentType: () => resolveParkedPaneOwnerAgent(worktreeId, tabId, paneKey),
        // Why: ordinary park already has a pane-owned title; the flag below requests a snapshot only when no pane did or after shared handoff.
        callbacks: {
          ...sideEffects.callbacks,
          onCommandFinished: (exitCode) => {
            if (cycleActive) {
              commandStatusPolicy.onCommandFinished(exitCode)
            }
          },
          onProgress: applyProgress,
          onCommandCodeWorking: (prompt) => {
            if (cycleActive) {
              commandStatusPolicy.onCommandCodeWorking(prompt)
            }
          },
          onCommandCodeDone: (prompt) => {
            if (cycleActive) {
              commandStatusPolicy.onCommandCodeDone(prompt)
            }
          },
          onPrLink: (link) => {
            if (!cycleActive) {
              return
            }
            useAppStore.getState().observeTerminalGitHubPullRequestLink(worktreeId, link, {
              tabId,
              paneKey,
              ptyId,
              executionHostId: workspaceOwner?.executionHostId ?? undefined
            })
          }
        },
        // Request a title snapshot after any shared-PTY handoff (promotion or cross-tab takeover), or on cold-start registration.
        restoreTitleOnRegister:
          context.promoted ||
          context.tookOverFromOtherTab ||
          options.restoreTitleOnRegister === true
      })
    : null

  // Why: parked tabs are the canonical hidden view — mark the PTY gated so main stops renderer byte delivery.
  const releaseHiddenDeliveryClaim = hiddenDeliveryGateActive
    ? acquireHiddenRendererPtyDeliveryClaim(ptyId)
    : null

  const processLiveData = (data: string): void => {
    if (!cycleActive || !processor) {
      return
    }
    processor.processData(data, {})
    const progress = progressScanner?.scan(data, commandFinishedScanner?.scan(data) ?? -1)
    if (progress !== undefined) {
      applyProgress(progress)
    }
    commandCodeOutputStatusDetector?.observe(data)
    if (observeTerminalGitHubPRLink) {
      for (const link of observeTerminalGitHubPRLink(data)) {
        useAppStore.getState().observeTerminalGitHubPullRequestLink(worktreeId, link, {
          tabId,
          paneKey,
          ptyId,
          executionHostId: workspaceOwner?.executionHostId ?? undefined
        })
      }
    }
  }
  // Paired hosts deliver facts on the environment stream; parked PTYs consume no multiplex slots or raw bytes.
  const unsubscribeByteParsers =
    processor === null ? null : subscribeToPtyData(ptyId, processLiveData)

  return {
    detachForHandoff: (options) => {
      if (stopped || detachedForHandoff) {
        return
      }
      detachedForHandoff = true
      cycleActive = false
      unsubscribeByteParsers?.()
      unregisterFactConsumer?.({ deferFlush: true })
      if (options?.toOtherTab) {
        // The next owner hears the finish for its own pane only, so this ring would never clear.
        useAppStore.getState().setTerminalProgress(paneKey, null)
      }
    },
    stop: () => {
      if (stopped) {
        return
      }
      stopped = true
      try {
        // Drop the per-cycle processor gauge before store/IPC cleanup can throw and strand it.
        processor?.disposePendingSideEffectGauge()
        try {
          // Unhide before reveal remount registers handlers so main resumes delivery and emits its restore marker.
          releaseHiddenDeliveryClaim?.()
        } finally {
          if (!detachedForHandoff) {
            unsubscribeByteParsers?.()
          }
          // Solo dispose flushes queued burst facts while callbacks stay active; aborted handoff flushes into the open handoff buffer.
          unregisterFactConsumer?.()
        }
      } finally {
        cycleActive = false
        // Dispose old policy state before the revealed pane’s parsers take over.
        processor?.clearAccumulatedState()
        commandFinishedScanner?.reset()
        progressScanner?.reset()
        commandStatusPolicy.dispose()
        sideEffects.clearTimers()
      }
    }
  }
}

export function startParkedTerminalByteWatcher(
  options: ParkedTerminalByteWatcherOptions
): () => void {
  return registerParkedByteWatcherOwner({
    ptyId: options.ptyId,
    tabId: options.tabId,
    paneId: options.paneId,
    drivesTabTitle: options.drivesTabTitle ?? true,
    initialTitle: options.initialTitle,
    startCycle: (context) => startActiveParkedByteWatcherCycle(options, context)
  })
}
