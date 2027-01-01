import type {
  ProviderProcessCloseOptions,
  ProviderProcessCloseResult
} from '../../provider-process/provider-process-close'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'

export type ZcodeAppServerLaunch = ProviderProcessLaunch

export type ZcodeAppServerRequestOptions = {
  timeoutMs?: number | null
  signal?: AbortSignal
  /** A Stop can withdraw queued input only until the stream owns the frame. */
  abortBeforeWriteOnly?: true
  /** Discard a frame prepared for an obsolete context while it is still in the queue. */
  invalidateBeforeWrite?: AbortSignal
  onWrite?: () => void
}

export type ZcodeAppServerExit = {
  requestedClose: boolean
  code: number | null
  signal: NodeJS.Signals | null
  processless: boolean
  stderr: string
  processExit: {
    root: 'live' | 'unverifiable' | 'exited'
    workload: 'live' | 'unverifiable' | 'exited'
  }
  deathEvidenceKind?: 'kill-delivered'
  outcomeLost?: true
}

export type ZcodeAppServerHandlers = {
  onNotification?: (method: string, params: unknown) => void
  onRequest?: (method: string, params: unknown, id: number | string) => void
  onUnhandledFrame?: (kind: string, detail: unknown) => void
  onClose?: (error: Error) => void
  onExit?: (error: Error, facts: ZcodeAppServerExit) => void
}

export type ZcodeAppServerConnection = {
  readonly pid: number | undefined
  readonly closeResult?: ProviderProcessCloseResult | null
  readonly closed: boolean
  readonly spawned: Promise<void>
  readonly stderrTail: () => string
  request: <T = unknown>(
    method: string,
    params?: unknown,
    options?: ZcodeAppServerRequestOptions
  ) => Promise<T>
  notify: (method: string, params?: unknown) => void
  respond: (id: number | string, result: unknown) => void
  respondWithError: (id: number | string, code: number, message: string, data?: unknown) => void
  pauseReading: () => void
  resumeReading: () => void
  close: (options?: ProviderProcessCloseOptions) => Promise<boolean>
  forceClose: () => Promise<boolean>
}
