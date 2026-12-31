import { measurePtyCellSize } from './geometry/pty-cell-size'
import { useAppStore } from '@/store'
import { resolveWindowsShellOverride } from '@/lib/pane-manager/terminal-protocol/windows-pty-compatibility'
import {
  notifyTerminalInputNotSent,
  notifyTerminalTypingDiscardedBeforeBind
} from '../input/terminal-input-not-sent-notice'
import { isWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { mirroredPaneResumeHint } from './startup/mirrored-pane-resume-hint'
import { shouldRetainDisposedPaneSpawn } from './spawn/disposed-spawn-retention'
import { findColdRestoreResumeSource } from './startup/cold-restore-resume-startup'
import { mainStartsPane } from './spawn/main-starts-pane'
import { requestTerminalPaneRecovery } from '../render-health/recovery/terminal-pane-recovery'
import type { IpcPtyTransportOptions } from '../pty-transport/pty-transport-types'
import { commandSessionOptions } from '@/lib/agent-session/launch/startup/command-session-options'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import type { PtyPaneStartup } from './startup/pty-pane-startup'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneSessionBase, PaneTerminalEvents } from './pane-session-field-groups'
import type { PaneTransportBootstrap } from './host-ownership/pane-transport-bootstrap'

/** A split waiting on its inherited cwd, or remounted with handed-off keys; it holds keys as before. */
export function isDeferredSplitInputHold(session: Pick<ConnectPanePtySession, 'deps'>): boolean {
  return Boolean(session.deps.cwdPromise || session.deps.preconnectInput?.length)
}

export type PaneHasStartupWorkSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'runtimeEnvironmentId' | 'paneStartup' | 'getSleepingRecordForPane'>

/** Startup command, agent resume, or main-owned launch that runs after PTY binding. */
export function paneHasStartupWork(session: PaneHasStartupWorkSession): boolean {
  return paneHasKnownStartupWork(session) || mainStartsPane(session)
}

/** Spawn env alone is not post-bind work; a plain paired terminal types as a plain shell does (#39852). */
function startupPlansPostBindWork(startup: PtyPaneStartup): boolean {
  return Boolean(
    startup &&
    (startup.command !== undefined ||
      startup.agentLaunch !== undefined ||
      startup.freshAgentLaunch !== undefined ||
      startup.resumeProviderSession !== undefined ||
      startup.launchConfig !== undefined ||
      startup.draftPrompt !== undefined)
  )
}

function paneHasKnownStartupWork(
  session: Pick<ConnectPanePtySession, 'paneStartup' | 'getSleepingRecordForPane' | 'cacheKey'>
): boolean {
  const state = useAppStore.getState()
  return Boolean(
    startupPlansPostBindWork(session.paneStartup) ||
    session.getSleepingRecordForPane(state) ||
    findColdRestoreResumeSource(session, state)
  )
}

/** Hold pre-bind keys only for plain/deferred shells. Flushing ahead of startup work could run a prompt
 * as a shell command or corrupt the launch; agent panes retain a draft (agent-pre-ready-typed-draft.ts).
 * Why not mainStartsPane: main sends its startup work at spawn, before this pane attaches, so held keys follow it. */
function holdsInputUntilConnect(
  session: Pick<ConnectPanePtySession, 'paneStartup' | 'getSleepingRecordForPane' | 'cacheKey'>
): boolean {
  return !paneHasKnownStartupWork(session)
}

/**
 * Whether the pane may show an old terminal: it mirrors a host's tab. Before its first connect, also:
 * its leaf names a terminal or it shows output. Those are not re-read at bind, where the fresh create
 * causes both.
 */
function paneMayShowOldTerminal(
  session: PaneSessionBase & Pick<ConnectPanePtySession, 'restoredPtyIdForTransport'>,
  atBind: boolean
): boolean {
  if (isWebTerminalSurfaceTabId(session.deps.tabId)) {
    return true
  }
  if (atBind) {
    return false
  }
  const state = useAppStore.getState()
  return Boolean(
    session.restoredPtyIdForTransport ||
    state.terminalLayoutsByTabId[session.deps.tabId]?.ptyIdsByLeafId?.[session.pane.leafId] ||
    terminalShowsOutput(session.pane.terminal)
  )
}

function terminalShowsOutput(terminal: ManagedPane['terminal']): boolean {
  const buffer = terminal.buffer?.active
  if (!buffer) {
    return false
  }
  if (buffer.baseY > 0) {
    return true
  }
  for (let row = 0; row < buffer.length; row += 1) {
    if (buffer.getLine(row)?.translateToString(true)) {
      return true
    }
  }
  return false
}

export type PaneTransportOptionsSession = PaneTerminalEvents &
  PaneHasStartupWorkSession &
  PaneTransportBootstrap &
  Pick<
    ConnectPanePtySession,
    | 'shellOverride'
    | 'noteTerminalInputForPty'
    | 'worktreeConnectionId'
    | 'executionHostId'
    | 'interruptedLine'
    | 'paneEnv'
    | 'shouldDeliverStartupViaTerminalPaste'
    | 'projectRuntime'
    | 'launchToken'
    | 'onExit'
    | 'onPtySpawn'
    | 'onPtyRebind'
    | 'terminalRecoveryGeneration'
    | 'terminalRecoveryInstance'
    | 'mainSideEffectAuthority'
    | 'restoredPtyIdForTransport'
  >

export function buildPaneTransportOptions(
  session: PaneTransportOptionsSession
): IpcPtyTransportOptions {
  const holdsInput = holdsInputUntilConnect(session)
  const isWindows = typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows')
  const localEffectiveShell = isWindows
    ? resolveWindowsShellOverride(
        session.shellOverride,
        useAppStore.getState().settings?.terminalWindowsShell
      )
    : session.shellOverride
  return {
    getCellSize: (mode) => measurePtyCellSize(session.pane.terminal, mode),
    restoredPtyId: session.restoredPtyIdForTransport ?? undefined,
    onDrivingInputAttempt: (ptyId) => session.noteTerminalInputForPty(ptyId),
    // Why mirrored only: the host owns those panes' resume, so it decides whether to use this.
    ...(isWebTerminalSurfaceTabId(session.deps.tabId)
      ? {
          resumeHintForUserOpen: () => {
            const state = useAppStore.getState()
            return mirroredPaneResumeHint(
              session.getSleepingRecordForPane(state),
              {
                paneKey: session.cacheKey,
                tabId: session.deps.tabId,
                worktreeId: session.deps.worktreeId,
                connectionId: session.worktreeConnectionId,
                executionHostId: session.executionHostId
              },
              state.paneForegroundAgentByPaneKey
            )
          }
        }
      : {}),
    terminalKittyKeyboardProtocol:
      session.pane.terminal.options.vtExtensions?.kittyKeyboard === true,
    cwd: session.deps.cwd,
    ...(holdsInput
      ? {
          bufferInputUntilConnect: true,
          // Why: a resume source can land between mount and bind; keys must not flush ahead of it.
          releasePreconnectInput: () => holdsInputUntilConnect(session)
        }
      : {}),
    // Why: typing on old pixels must never reach a fresh shell (#10065).
    ...(holdsInput
      ? {
          keepTypeAheadForNewTerminal: (phase: 'connect' | 'bind') =>
            !paneMayShowOldTerminal(session, phase === 'bind'),
          // The server marked this pane slept/resuming: the terminal its wake binds is its own, not a replacement.
          keepTypeAheadThroughWake: () => {
            const status =
              useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status
            return status === 'sleeping' || status === 'resuming'
          }
        }
      : {}),
    // Why gated: a seed alone arms the transport hold, which would flush ahead of startup work.
    ...(holdsInput && session.deps.preconnectInput?.length
      ? { preconnectInput: session.deps.preconnectInput }
      : {}),
    ...(session.deps.onPreconnectInput
      ? { onPreconnectInput: session.deps.onPreconnectInput }
      : {}),
    onDiscardPreconnectInput: session.deps.onDiscardPreconnectInput,
    onTypingDiscardedBeforeBind: () => {
      session.interruptedLine.onTerminalReplaced()
      notifyTerminalTypingDiscardedBeforeBind(session.deps.tabId)
    },
    onTypingDiscardedAtReplacement: () => notifyTerminalInputNotSent(session.deps.tabId),
    onTerminalReplaced: () => session.interruptedLine.onTerminalReplaced(),
    env: session.paneEnv,
    ...(session.paneStartup?.envToDelete ? { envToDelete: session.paneStartup.envToDelete } : {}),
    command: session.shouldDeliverStartupViaTerminalPaste
      ? undefined
      : session.paneStartup?.command,
    startupCommandDelivery: session.shouldDeliverStartupViaTerminalPaste
      ? undefined
      : session.paneStartup?.startupCommandDelivery,
    executionHostId: session.executionHostId,
    worktreeId: session.deps.worktreeId,
    // Flush pane↔PTY binding before spawn reply so a SIGKILL cannot lose it.
    tabId: session.deps.tabId,
    leafId: session.pane.leafId,
    ...(session.deps.placement ? { placement: session.deps.placement } : {}),
    activate: session.deps.isActiveRef.current && session.deps.isVisibleRef.current,
    ...(session.shellOverride ? { shellOverride: session.shellOverride } : {}),
    ...(localEffectiveShell ? { localEffectiveShell } : {}),
    ...(session.projectRuntime ? { projectRuntime: session.projectRuntime } : {}),
    ...(session.terminalColorQueryReplies
      ? { terminalColorQueryReplies: session.terminalColorQueryReplies }
      : {}),
    ...(session.paneStartup?.launchConfig
      ? { launchConfig: session.paneStartup.launchConfig }
      : {}),
    ...(session.paneStartup?.resumeProviderSession
      ? { resumeProviderSession: session.paneStartup.resumeProviderSession }
      : {}),
    ...(session.paneStartup?.resumeOrigin
      ? { resumeOrigin: session.paneStartup.resumeOrigin }
      : {}),
    ...(session.paneStartup?.resumeSource?.record?.paneKey
      ? { resumeSourcePaneKey: session.paneStartup.resumeSource.record.paneKey }
      : {}),
    ...((session.paneStartup?.initialAgentStatus?.prompt ?? session.paneStartup?.draftPrompt)
      ? {
          agentPrompt:
            session.paneStartup?.initialAgentStatus?.prompt ?? session.paneStartup?.draftPrompt
        }
      : {}),
    ...(session.paneStartup?.initialAgentStatus?.prompt
      ? { agentPromptDelivery: 'auto-submit' as const }
      : session.paneStartup?.draftPrompt
        ? { agentPromptDelivery: 'draft' as const }
        : {}),
    ...(session.paneStartup?.freshAgentLaunch
      ? { freshAgentLaunch: session.paneStartup.freshAgentLaunch }
      : {}),
    ...(session.paneStartup?.agentArgsOverride !== undefined
      ? { agentArgsOverride: session.paneStartup.agentArgsOverride }
      : {}),
    ...(session.agentLaunchPreferences
      ? { agentLaunchPreferences: session.agentLaunchPreferences }
      : {}),
    ...(session.launchToken ? { launchToken: session.launchToken } : {}),
    ...(session.paneStartup?.launchAgent ? { launchAgent: session.paneStartup.launchAgent } : {}),
    ...(session.paneStartup?.trustWorktreeId
      ? { trustWorktreeId: session.paneStartup.trustWorktreeId }
      : {}),
    ...(session.paneStartup?.agentLaunch ? { agentLaunch: session.paneStartup.agentLaunch } : {}),
    ...commandSessionOptions(session.paneStartup),
    ...(session.paneStartup?.telemetry ? { telemetry: session.paneStartup.telemetry } : {}),
    onPtyExit: session.onExit,
    onPtySpawn: session.onPtySpawn,
    onPtyRebind: session.onPtyRebind,
    // Why a remount: the exit already tore down this mount's PTY state, so a fresh mount attaches.
    onHostReboundExitedPty: (ptyId) =>
      void requestTerminalPaneRecovery({
        tabId: session.deps.tabId,
        ptyId,
        reason: 'host-rebound-exited-pane',
        // Why: a new host process is fresh evidence a failed attempt can't refuse; the cap still holds.
        trigger: 'host-evidence',
        terminalRecoveryGeneration: session.terminalRecoveryGeneration,
        terminalRecoveryInstanceId: session.terminalRecoveryInstance.id
      }),
    retainDisposedSpawn: () =>
      shouldRetainDisposedPaneSpawn(
        useAppStore.getState(),
        session.deps.worktreeId,
        session.deps.tabId,
        session.pane.leafId,
        session.executionHostId
      ),
    ...(session.mainSideEffectAuthority
      ? {}
      : {
          onTitleChange: session.onTitleChange,
          onBell: () => session.bellCompletionArbitration.noteBell(),
          onAgentBecameIdle: session.onAgentBecameIdle,
          onAgentBecameWorking: session.onAgentBecameWorking,
          onAgentExited: session.onAgentExited
        }),
    // Local main owns OSC 9999 and forwards hook identity; remote-runtime streams bypass main and retain renderer ownership.
    ...(session.shouldOwnAgentStatusInRenderer
      ? { onAgentStatus: session.handleRendererOwnedAgentStatus }
      : {})
  }
}
