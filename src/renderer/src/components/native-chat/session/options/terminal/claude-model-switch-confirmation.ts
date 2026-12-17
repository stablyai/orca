import { subscribeToPtyData } from '../../../../terminal-pane/pty-transport/delivery/pty-data-sidecar-subscriptions'
import { isRemoteRuntimePtyId } from '../../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { sendRuntimePtyInput } from '@/runtime/hosted-terminals/input/runtime-terminal-input-send'
import {
  captureRemotePtyOwner,
  subscribeToRuntimeTerminalData,
  type RemotePtyOwner
} from '@/runtime/hosted-terminals/streams/runtime-terminal-data-subscription'
import { NATIVE_CHAT_SUBMIT } from '../../../../../../../shared/native-chat/input/composer/native-chat-paste-bytes'
import { stripScrollbackAnsi } from '../../terminal/assembly/native-chat-scrape-fallback'
import type { ClaudeModelSwitchOutcome } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-dispatch'

const DETECTION_TIMEOUT_MS = 5_000
const MAX_OBSERVED_BYTES = 64 * 1024

type SubscribeToData = (watcher: (data: string) => void) => Promise<() => void> | (() => void)

export type ClaudeModelSwitchConfirmationObserver = {
  ready: Promise<boolean>
  result: Promise<ClaudeModelSwitchOutcome>
  arm(): void
  startDetection(): void
  dispose(): void
}

export function hasClaudeModelSwitchConfirmation(buffer: string): boolean {
  const text = compactTerminalText(buffer)
  return (
    text.includes('switchmodel?') && text.includes('thisconversationiscachedforthecurrentmodel')
  )
}

function compactTerminalText(buffer: string): string {
  // Cursor-column escapes replace literal TUI spaces, so match independently of rendered gaps.
  return stripScrollbackAnsi(buffer).replace(/\s+/g, '').toLowerCase()
}

function hasClaudeModelSwitchSuccess(buffer: string, modelLabel: string): boolean {
  const text = compactTerminalText(buffer)
  // Claude echoes neither the vendor prefix nor Orca's picker-only `alias` suffix.
  const label = modelLabel.replace(/^claude[\s-]+/i, '').replace(/\s+alias$/i, '')
  const marker = `setmodelto${label.replace(/\s+/g, '').toLowerCase()}`
  if (text.includes(marker)) {
    return true
  }
  // Match every picker token so a versioned echo cannot confirm the wrong context variant.
  const labelTokens = label.toLowerCase().match(/[a-z]+|\d+[a-z]*/g) ?? []
  const successStart = text.lastIndexOf('setmodelto')
  if (successStart === -1 || labelTokens.length === 0) {
    return false
  }
  const successText = text.slice(successStart)
  let tokenEnd = 0
  for (const token of labelTokens) {
    const tokenStart = successText.indexOf(token, tokenEnd)
    if (tokenStart === -1) {
      return false
    }
    tokenEnd = tokenStart + token.length
  }
  return true
}

function hasClaudeModelSwitchRejection(buffer: string): boolean {
  return compactTerminalText(buffer).includes('keptmodelas')
}

function subscribeToClaudeModelSwitchData(args: {
  ptyId: string
  owner?: RemotePtyOwner
  signal: AbortSignal
  unavailable: () => void
  subscribeToData?: SubscribeToData
  watcher: (data: string) => void
}): Promise<() => void> | (() => void) {
  if (args.subscribeToData) {
    return args.subscribeToData(args.watcher)
  }
  if (isRemoteRuntimePtyId(args.ptyId)) {
    return subscribeToRuntimeTerminalData(
      args.ptyId,
      `desktop:native-chat-model-switch:${args.ptyId}`,
      args.watcher,
      {
        owner: args.owner,
        startAtLiveTail: true,
        signal: args.signal,
        onEnd: args.unavailable,
        onError: args.unavailable,
        onTransportClose: args.unavailable
      }
    )
  }
  return subscribeToPtyData(args.ptyId, args.watcher)
}

export function createClaudeModelSwitchConfirmationObserver(args: {
  ptyId: string
  owner?: RemotePtyOwner
  onUnavailable?: () => void
  expectedModelLabel: string | null
  subscribeToData?: SubscribeToData
  submitConfirmation?: () => boolean | void
  timeoutMs?: number
}): ClaudeModelSwitchConfirmationObserver {
  const owner = args.owner ?? captureRemotePtyOwner(args.ptyId)
  const controller = new AbortController()
  let armed = false
  let settled = false
  let confirmationSubmitted = false
  let observed = ''
  let timeout: ReturnType<typeof setTimeout> | null = null
  let unsubscribe: (() => void) | null = null
  let resolveResult!: (outcome: ClaudeModelSwitchOutcome) => void
  const result = new Promise<ClaudeModelSwitchOutcome>((resolve) => {
    resolveResult = resolve
  })

  const finish = (outcome: ClaudeModelSwitchOutcome): void => {
    if (settled) {
      return
    }
    settled = true
    controller.abort()
    if (timeout !== null) {
      clearTimeout(timeout)
      timeout = null
    }
    unsubscribe?.()
    unsubscribe = null
    resolveResult(outcome)
  }

  const scheduleTimeout = (): void => {
    if (timeout !== null) {
      clearTimeout(timeout)
    }
    timeout = setTimeout(() => finish('unknown'), args.timeoutMs ?? DETECTION_TIMEOUT_MS)
  }

  const observeData = (data: string): void => {
    if (!armed || settled) {
      return
    }
    observed = `${observed}${data}`.slice(-MAX_OBSERVED_BYTES)
    if (args.expectedModelLabel && hasClaudeModelSwitchSuccess(observed, args.expectedModelLabel)) {
      finish('applied')
      return
    }
    if (hasClaudeModelSwitchRejection(observed)) {
      finish('rejected')
      return
    }
    if (!confirmationSubmitted && hasClaudeModelSwitchConfirmation(observed)) {
      confirmationSubmitted = true
      try {
        // The picker already authorizes switching; this exact warning defaults to Yes and needs one Enter.
        const accepted = args.submitConfirmation
          ? args.submitConfirmation() !== false
          : sendRuntimePtyInput(args.ptyId, NATIVE_CHAT_SUBMIT, 'driving', owner, controller.signal)
        if (!accepted) {
          finish('unknown')
          return
        }
        scheduleTimeout()
      } catch {
        finish('unknown')
      }
    }
  }

  async function subscribe(): Promise<boolean> {
    try {
      const dispose = await subscribeToClaudeModelSwitchData({
        ptyId: args.ptyId,
        owner,
        signal: controller.signal,
        subscribeToData: args.subscribeToData,
        unavailable: () => {
          if (!settled) {
            args.onUnavailable?.()
            finish('unknown')
          }
        },
        watcher: observeData
      })
      if (settled) {
        dispose()
        return false
      }
      unsubscribe = dispose
      return true
    } catch {
      finish('unknown')
      return false
    }
  }

  return {
    ready: subscribe(),
    result,
    arm: () => {
      if (settled || armed) {
        return
      }
      armed = true
    },
    startDetection: () => {
      // Start timeout at command delivery; SSH body/Enter latency must not consume the response window.
      if (settled) {
        return
      }
      scheduleTimeout()
    },
    dispose: () => finish('unknown')
  }
}
