import { claimMenuTerminalCreate } from '@/components/terminal-pane/input/focus/terminal-menu-handoff'
import { createWebRuntimeSessionTerminalResult } from './web-runtime-terminal-create-operation'
import { resolveWebRuntimeSessionEnvironmentId } from '../../web-session-tabs-sync/workspace-selection/web-runtime-session-workspace-routing'
import { useAppStore } from '../../../store/index'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import type {
  CreateWebRuntimeSessionTerminalArgs,
  WebRuntimeTerminalCreateOutcome,
  CreateWebRuntimeSessionTerminalOnHostArgs,
  CreatedWebRuntimeSessionTerminal
} from './terminal-create-contracts'
import { notifyWebRuntimeTerminalCreateFailure } from './web-runtime-terminal-create-failure-notice'
import { webTerminalMirroredTabId } from '../placement/web-session-terminal-placement'
import { relayedWslHostUnavailable } from '../../hosts/platform/relayed-wsl-host-platform-fact'
import { relistRelayedWslHostAfterRefusal } from '../../hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { relayedWslHostOf } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  startStoppedWslHostForUserAct,
  stoppedWslHostMessage,
  wslHostStartFailedMessage
} from '../../hosts/wsl/wsl-host-user-start'

type TerminalCreateOptions = { notifyFailure?: boolean; userAct?: boolean }

/**
 * Toast host failure here because no mirrored pane can show it; callers reporting themselves use
 * notifyFailure:false. `userAct` marks a New Terminal the user asked for: it may start a stopped WSL
 * host, or wake a relayed one its machine stopped idle, which nothing automatic does (E9).
 */
export async function createWebRuntimeSessionTerminal(
  args: CreateWebRuntimeSessionTerminalArgs,
  options: TerminalCreateOptions = {}
): Promise<WebRuntimeTerminalCreateOutcome> {
  const environmentId = resolveWebRuntimeSessionEnvironmentId(
    args.environmentId,
    useAppStore.getState().settings?.activeRuntimeEnvironmentId
  )
  return await createWebRuntimeTerminal(args, environmentId, options)
}

export async function createWebRuntimeSessionTerminalOnHost(
  args: CreateWebRuntimeSessionTerminalOnHostArgs,
  options: TerminalCreateOptions = {}
): Promise<WebRuntimeTerminalCreateOutcome> {
  return await createWebRuntimeTerminal(args, args.environmentId, options)
}

async function createWebRuntimeTerminal(
  args: CreateWebRuntimeSessionTerminalArgs,
  environmentId: string | null,
  options: TerminalCreateOptions
): Promise<WebRuntimeTerminalCreateOutcome> {
  const settleMenuFocus =
    args.settleMenuFocus ??
    (args.autoFocus === false ? claimMenuTerminalCreate(args.worktreeId) : undefined)
  try {
    const outcome = await prepareAndCreateTerminal(args, environmentId, options, () =>
      createWebRuntimeSessionTerminalResult({ ...args, environmentId, settleMenuFocus })
    )
    if (outcome.status === 'failed') {
      settleMenuFocus?.(null)
    }
    return outcome
  } catch (error) {
    settleMenuFocus?.(null)
    throw error
  }
}

async function prepareAndCreateTerminal(
  args: CreateWebRuntimeSessionTerminalArgs,
  environmentId: string | null,
  options: TerminalCreateOptions,
  create: () => Promise<CreatedWebRuntimeSessionTerminal>
): Promise<WebRuntimeTerminalCreateOutcome> {
  if (options.userAct && args.activate !== false) {
    cancelPendingBotThreadOpen()
  }
  const notify = (message: string): void => {
    if (options.notifyFailure !== false) {
      notifyWebRuntimeTerminalCreateFailure(message, {
        environmentId: args.environmentId ?? null,
        worktreeId: args.worktreeId
      })
    }
  }
  const relayedHost =
    options.userAct && args.environmentId
      ? relayedWslHostOf(toRuntimeExecutionHostId(args.environmentId))
      : null
  if (relayedHost && args.environmentId) {
    // Woken quietly: this act says why it failed once, through its own notice or its caller's.
    const { relayedWslHostWakeFailedMessage, wakeIdleRelayedWslHostForUserAct } =
      await import('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-wake')
    if (
      (await wakeIdleRelayedWslHostForUserAct(args.environmentId, { quiet: true })) ===
      'wake-failed'
    ) {
      const message = relayedWslHostWakeFailedMessage(relayedHost)
      notify(message)
      return { status: 'failed', message }
    }
  } else if (options.userAct) {
    // A caller that tells failures itself (notifyFailure: false) gets the start's own words, told
    // once by it; otherwise the start already told the user why, and the host is still stopped.
    const quiet = options.notifyFailure === false
    if (!(await startStoppedWslHostForUserAct(args.environmentId, { quiet }))) {
      const message =
        quiet && args.environmentId
          ? wslHostStartFailedMessage(args.environmentId)
          : stoppedWslHostMessage(args.environmentId)
      return { status: 'failed', message }
    }
  }
  // Why: a relayed WSL host's machine already says why nothing reaches it; the relay would not.
  const relayed = environmentId
    ? relayedWslHostUnavailable(environmentId, readRuntimeStatuses())
    : null
  if (relayed && !relayed.pending) {
    notify(relayed.reason)
    return { status: 'failed', message: relayed.reason }
  }
  const created = await create()
  if (created.hostFailed && environmentId) {
    void relistRelayedWslHostAfterRefusal(environmentId)
  }
  // A New Terminal the user asked for always says why it failed, even before reaching the host.
  if (created.outcome.status === 'failed' && (created.hostFailed || options.userAct)) {
    notify(created.outcome.message)
  }
  return created.outcome.status === 'created' && created.hostTabId
    ? { ...created.outcome, mirroredTabId: webTerminalMirroredTabId(created.hostTabId) }
    : created.outcome
}
