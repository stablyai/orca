import type { SshConnectionState } from '#shared/remote-runtime/ssh/ssh-types'
import { isBackendUnavailableError } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { useAppStore } from '@/store/index'
import { hydrateDirectSshInitialState } from './direct-ssh-initial-state-hydration'

function disconnectedState(targetId: string): SshConnectionState {
  return { targetId, status: 'disconnected', error: null, reconnectAttempt: 0 }
}

export function updatePendingSshRetry(
  reconnect: Set<string>,
  targetId: string,
  state: SshConnectionState
): void {
  if (state.status !== 'connecting' && state.status !== 'reconnecting') {
    reconnect.delete(targetId)
  }
}

export function disconnectBackendSsh(reconnect: Set<string>): void {
  const store = useAppStore.getState()
  for (const { requestId } of store.sshCredentialQueue) {
    store.removeSshCredentialRequest(requestId)
  }
  for (const [targetId, state] of store.sshConnectionStates) {
    if (state.status === 'connected' || state.status === 'reconnecting') {
      reconnect.add(targetId)
    }
    store.setSshConnectionState(targetId, disconnectedState(targetId))
  }
}

export function recoverBackendSsh(
  reconnect: Set<string>,
  obsolete: () => boolean,
  watermarks: ReadonlyMap<string, number>,
  apply: (targetId: string, state: SshConnectionState) => void
): Promise<void> {
  const retry = async (targetId: string): Promise<void> => {
    const watermark = watermarks.get(targetId)
    const current = (): boolean => !obsolete() && watermarks.get(targetId) === watermark
    try {
      const needsPrompt = await window.api.ssh.needsPassphrasePrompt({ targetId })
      // A newer state push or removal also cancels this window's automatic attempt.
      if (current() && reconnect.has(targetId) && !needsPrompt) {
        await window.api.ssh.connect({ targetId, automatic: true })
      }
    } catch (error) {
      // The call can lose its backend before the window receives the disconnect event.
      if (isBackendUnavailableError(error)) {
        return
      }
    }
    if (current()) {
      reconnect.delete(targetId)
    }
  }
  return hydrateDirectSshInitialState(
    obsolete,
    watermarks,
    (targetId, state) => {
      updatePendingSshRetry(reconnect, targetId, state)
      apply(targetId, state)
    },
    undefined,
    (targetId) => {
      apply(targetId, disconnectedState(targetId))
      if (reconnect.has(targetId)) {
        void retry(targetId)
      }
    }
  )
}
