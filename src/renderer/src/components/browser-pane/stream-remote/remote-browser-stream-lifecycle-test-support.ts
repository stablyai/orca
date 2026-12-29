import type {
  BrowserJavaScriptDialogAnswer,
  BrowserJavaScriptDialogPrompt
} from '../../../../../shared/browser/prompts/browser-javascript-dialog'

export type FakeScreencastStream = {
  pageId: string
  params: unknown
  viewportWidth: number | undefined
  unsubscribeCount: number
  sentBinary: Uint8Array<ArrayBufferLike>[]
  emitReady: (extra?: { frameAck?: true; binaryControl?: true }) => void
  emitFrame: (bytes: Uint8Array<ArrayBufferLike>) => void
  emitViewportUpdated: (viewport?: {
    viewportWidth?: number
    viewportHeight?: number
    deviceScaleFactor?: number
    mobile?: boolean
    requestId?: number
  }) => void
  emitViewportUpdateFailed: (message: string, requestId?: number) => void
  emitEnd: () => void
  emitStreamError: (message: string) => void
  emitMalformedSuccess: () => void
  emitResponseFailure: (code: string, message: string) => void
  emitTransportError: (code: string, message: string) => void
  emitClose: () => void
  emitDialog: (dialogType: string, message: string) => void
  emitDialogClosed: () => void
}

export type DialogAsk = {
  dialog: BrowserJavaScriptDialogPrompt
  signal: AbortSignal
  answer: (answer: BrowserJavaScriptDialogAnswer | null) => void
}

export type Gate = {
  wait: Promise<void>
  release: () => void
  fail: (error: unknown) => void
}

export function createGate(): Gate {
  let release!: () => void
  let fail!: (error: unknown) => void
  const wait = new Promise<void>((resolve, reject) => {
    release = () => resolve()
    fail = (error: unknown) => reject(error)
  })
  // Why: the gate is released by the test, not by this tick; an unhandled rejection would fail the run.
  wait.catch(() => {})
  return { wait, release, fail }
}

export function rpcError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}
