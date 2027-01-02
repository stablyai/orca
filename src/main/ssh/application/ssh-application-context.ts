import type { Store } from '../../persistence/loading-store/store'
import type { SshConnectionManager } from '../connection/ssh-connection-manager'
import type { SshPortForwardManager } from '../port-forwarding/ssh-port-forward'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

type SshShutdownDrainResult = {
  unfinished: readonly { targetId: string; phase: 'drain' | 'in-flight-join' | 'final-drain' }[]
  errors: readonly unknown[]
}

export let connectionManager: SshConnectionManager | null = null
export let portForwardManager: SshPortForwardManager | null = null
export let persistedStore: Store | null = null
export let currentRuntime: OrcaRuntimeService | undefined

let shutdownHandler: (() => Promise<SshShutdownDrainResult>) | null = null
let ensureStartedHandler: (() => Promise<void>) | null = null

export function setConnectionManager(next: SshConnectionManager | null): void {
  connectionManager = next
}

export function setPortForwardManager(next: SshPortForwardManager | null): void {
  portForwardManager = next
}

export function setPersistedStore(next: Store | null): void {
  persistedStore = next
}

export function setCurrentRuntime(next: OrcaRuntimeService | undefined): void {
  currentRuntime = next
}

export function registerSshShutdownHandler(
  handler: (() => Promise<SshShutdownDrainResult>) | null
): void {
  shutdownHandler = handler
}

export function runRegisteredSshShutdown(): Promise<SshShutdownDrainResult> {
  return shutdownHandler ? shutdownHandler() : Promise.resolve({ unfinished: [], errors: [] })
}

export function registerSshEnsureStarted(handler: (() => Promise<void>) | null): void {
  ensureStartedHandler = handler
}

export function ensureSshStarted(): Promise<void> {
  return ensureStartedHandler ? ensureStartedHandler() : Promise.resolve()
}
