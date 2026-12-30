import type { DraftPasteReadySignal } from '../../../../../../shared/agent-launch/catalog/tui-agent-config-types'
import { subscribeToPtyData } from '@/components/terminal-pane/pty-transport/delivery/pty-data-sidecar-subscriptions'
import { replayPreHandlerPtyData } from '@/components/terminal-pane/pty-transport/delivery/pty-pre-handler-buffer'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  subscribeToRuntimeTerminalData,
  type RemotePtyOwner
} from '@/runtime/hosted-terminals/streams/runtime-terminal-data-subscription'
import { createDraftPasteReadyScanner } from '../../../../../../shared/agent-launch/startup/readiness/draft-paste-ready-scanner'

const BRACKETED_PASTE_QUIET_MS = 1500

/** Reads a PTY's output beside xterm's own handler, starting with what arrived before the pane attached. */
export function observePtyOutput(
  ptyId: string,
  onData: (data: string) => void,
  onUnavailable: () => void,
  owner?: RemotePtyOwner
): () => void {
  if (!isRemoteRuntimePtyId(ptyId)) {
    const unsubscribe = subscribeToPtyData(ptyId, onData)
    // Replay early buffered output to this observer without consuming xterm’s primary copy.
    replayPreHandlerPtyData(ptyId, onData)
    return unsubscribe
  }
  const controller = new AbortController()
  void subscribeToRuntimeTerminalData(ptyId, `desktop:paste-ready:${ptyId}`, onData, {
    owner,
    signal: controller.signal,
    onEnd: onUnavailable,
    onError: onUnavailable,
    onTransportClose: onUnavailable
  }).catch(onUnavailable)
  return () => controller.abort()
}

/** Observe without taking xterm’s primary handler; retain recent bytes because readiness markers can span chunks and the pane may attach mid-flight. */
export function waitForAgentDraftInputReady(
  ptyId: string,
  timeoutMs: number,
  readySignal: DraftPasteReadySignal,
  owner?: RemotePtyOwner
): Promise<boolean | null> {
  return new Promise((resolve) => {
    let settled = false
    const scanner = createDraftPasteReadyScanner(readySignal)
    let quietTimer: number | null = null
    let graceTimer: number | null = null
    let hardTimer: number | null = null
    let unsubscribe: (() => void) | null = null

    const finish = (value: boolean | null): void => {
      if (settled) {
        return
      }
      settled = true
      if (hardTimer !== null) {
        window.clearTimeout(hardTimer)
      }
      if (quietTimer !== null) {
        window.clearTimeout(quietTimer)
      }
      if (graceTimer !== null) {
        window.clearTimeout(graceTimer)
      }
      unsubscribe?.()
      resolve(value)
    }

    const armQuietTimer = (): void => {
      if (quietTimer !== null) {
        window.clearTimeout(quietTimer)
      }
      quietTimer = window.setTimeout(() => finish(true), BRACKETED_PASTE_QUIET_MS)
    }

    const observeData = (data: string): void => {
      const { ready, armQuietTimer: shouldArm, readyAfterMs } = scanner.observe(data)
      if (ready) {
        finish(true)
        return
      }
      if (readyAfterMs === null && graceTimer !== null) {
        window.clearTimeout(graceTimer)
        graceTimer = null
      } else if (typeof readyAfterMs === 'number' && graceTimer === null) {
        graceTimer = window.setTimeout(() => finish(true), readyAfterMs)
      }
      if (shouldArm) {
        armQuietTimer()
      }
    }

    // Only a timeout permits a blind paste. A refused or lost observer cannot vouch for the PTY.
    unsubscribe = observePtyOutput(ptyId, observeData, () => finish(null), owner)
    if (settled) {
      unsubscribe()
    }

    if (!settled) {
      // A pending grace means the box was seen: take it, as the box rule would have.
      hardTimer = window.setTimeout(() => finish(graceTimer !== null), timeoutMs)
    }
  })
}
