import type {
  WorkerLifecycleNativeRequest,
  WorkerLifecycleNativeResult,
  WorkerLifecycleProcessPin
} from './native-worker-lifecycle-broker'

/** Public launch metadata carried only over the authenticated process-owner channel. */
export type WorkerLifecyclePtyPlan = {
  launchId: string
  helperPath: string
  socketRoot: string
  codexNativePath: string
  launcherPaths: string[]
}

export type WorkerLifecyclePtyIdentity = {
  launchId: string
  sessionId: string
  incarnationId: string
}

export type WorkerLifecyclePtyEvent = WorkerLifecyclePtyIdentity &
  (
    | { kind: 'ready'; socketPath: string; broker: WorkerLifecycleProcessPin }
    | { kind: 'authenticated'; codex: WorkerLifecycleProcessPin }
    | { kind: 'request'; request: WorkerLifecycleNativeRequest }
    | { kind: 'closed' }
  )

export type WorkerLifecyclePtyControl = WorkerLifecyclePtyIdentity &
  (
    | { action: 'start'; command: string }
    | { action: 'activate' }
    | { action: 'response'; id: string; result: WorkerLifecycleNativeResult }
    | { action: 'revoke' }
  )

export type WorkerLifecyclePtyLaunch = {
  plan: WorkerLifecyclePtyPlan
  /** Installed once before spawn; disconnection must call onClosed without adopting a new owner. */
  attach(control: (input: WorkerLifecyclePtyControl) => Promise<void>): void
  onEvent(event: WorkerLifecyclePtyEvent): void
  onClosed(): void
}
