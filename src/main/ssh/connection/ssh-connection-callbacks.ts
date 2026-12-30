import type { SshConnectionState } from '../../../shared/remote-runtime/ssh/ssh-types'

export type SshCredentialKind = 'passphrase' | 'password' | 'keyboard-interactive'

export type SshConnectionCallbacks = {
  onStateChange: (targetId: string, state: SshConnectionState) => void
  // Preserve RFC4256 echo flags so the UI hides secret challenge responses.
  onCredentialRequest?: (
    targetId: string,
    kind: SshCredentialKind,
    detail: string,
    echo?: boolean,
    /** Identifies the connect attempt; aborts when it is torn down. */
    signal?: AbortSignal,
    /** Aborts when only this request's ssh has gone; the prompt then resolves undefined, which is no decline. */
    abandoned?: AbortSignal
  ) => Promise<string | null | undefined>
}
