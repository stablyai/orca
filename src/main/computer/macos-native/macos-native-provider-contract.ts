import type net from 'node:net'
import { reportComputerDiagnostic } from '../sidecar-transport/computer-sidecar-diagnostics'
import type { ComputerProviderCapabilities } from '../../../shared/computer/computer-use-runtime-types'

export type NativeMethod =
  | 'handshake'
  | 'listApps'
  | 'launchApp'
  | 'listWindows'
  | 'getAppState'
  | 'click'
  | 'performSecondaryAction'
  | 'scroll'
  | 'drag'
  | 'typeText'
  | 'pressKey'
  | 'hotkey'
  | 'pasteText'
  | 'setValue'
  | 'runSteps'
  | 'terminate'

export type NativeActionMethod = Exclude<
  NativeMethod,
  'handshake' | 'listApps' | 'launchApp' | 'listWindows' | 'getAppState' | 'runSteps' | 'terminate'
>

/** How long the helper waited for its lock and then worked, in ms. Absent from older helpers. */
export type NativeReplyTiming = { queueMs: number; ms: number }

export type NativeResponse = (
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { code: string; message: string } }
  // A batch's step report, sent on the request's id before its reply.
  | { id: number; event: unknown }
) & { timing?: NativeReplyTiming }

export type PendingNativeRequest = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export const REQUIRED_MACOS_PROVIDER_PROTOCOL_VERSION = 1

/** With ORCA_COMPUTER_TIMING=1, logs what the helper spent on each reply, to tell it from transport time. */
export function reportNativeReplyTiming(response: NativeResponse): void {
  if (process.env.ORCA_COMPUTER_TIMING === '1' && response.timing) {
    reportComputerDiagnostic(
      `helper reply ${response.id}: ${response.timing.ms} ms, queued ${response.timing.queueMs} ms`
    )
  }
}

export function assertMacOSProviderCapability(
  capabilities: ComputerProviderCapabilities | null,
  group: keyof ComputerProviderCapabilities['supports'],
  capability: string
): boolean {
  const groupCapabilities = capabilities?.supports[group] as Record<string, boolean> | undefined
  return groupCapabilities?.[capability] === true
}

export function macOSActionCapabilityKey(
  method: NativeActionMethod
): keyof ComputerProviderCapabilities['supports']['actions'] {
  const keys = {
    click: 'click',
    performSecondaryAction: 'performAction',
    scroll: 'scroll',
    drag: 'drag',
    typeText: 'typeText',
    pressKey: 'pressKey',
    hotkey: 'hotkey',
    pasteText: 'pasteText',
    setValue: 'setValue'
  } satisfies Record<NativeActionMethod, keyof ComputerProviderCapabilities['supports']['actions']>
  return keys[method]
}

export function writeNativeProviderLine(transport: net.Socket, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    transport.write(line, (error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}
