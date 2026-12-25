import { randomUUID } from 'node:crypto'
import { SSH_CREDENTIAL_TIMEOUT_MS } from '../../ssh/connection/ssh-connection-timing'
import type { SshCredentialKind } from '../../ssh/connection/ssh-connection-callbacks'
import { recordSshCredentialDeclined } from '../../ssh/authentication/ssh-credential-decline'
import { sshDesktopHost } from '../../ssh/application/ssh-desktop-host'
import {
  runUserAskpass,
  type UserAskpassRequest
} from '../../ssh/system-transport/user-askpass-helper'

/** How long abandoned prompts went unanswered in a row, so short commands cannot keep reopening an ignored prompt. */
const unansweredMsByAttempt = new WeakMap<AbortSignal, number>()

const pendingRequests = new Map<
  string,
  { targetId: string; resolve: (value: string | null) => void; close: () => void }
>()

export function requestCredential(
  targetId: string,
  kind: SshCredentialKind,
  detail: string,
  echo?: boolean,
  signal?: AbortSignal,
  abandoned?: AbortSignal,
  userAskpass?: UserAskpassRequest
): Promise<string | null | undefined> {
  if (abandoned?.aborted) {
    return Promise.resolve(undefined)
  }
  const requestId = randomUUID()
  const { promise, resolve } = Promise.withResolvers<string | null | undefined>()
  const openedAt = performance.now()
  const helperRun = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  const finish = (value: string | null | undefined): void => {
    if (!pendingRequests.delete(requestId)) {
      return
    }
    clearTimeout(timer)
    helperRun.abort()
    signal?.removeEventListener('abort', onAbort)
    abandoned?.removeEventListener('abort', onAbandoned)
    sshDesktopHost().publish('ssh:credential-resolved', { requestId })
    resolve(value)
  }
  const onAbort = (): void => finish(null)
  // Teardown abort is not a credential decline; only user cancellation or timeout declines.
  const decline = (): void => {
    if (!pendingRequests.has(requestId)) {
      return
    }
    recordSshCredentialDeclined(targetId, signal)
    finish(null)
    // One Cancel declines the host, including queued prompts that would otherwise open next.
    for (const [otherId, other] of pendingRequests) {
      if (otherId !== requestId && other.targetId === targetId) {
        other.close()
      }
    }
  }
  const onAbandoned = (): void => {
    const previousMs = (signal && unansweredMsByAttempt.get(signal)) ?? 0
    const unansweredMs = previousMs + performance.now() - openedAt
    if (unansweredMs >= SSH_CREDENTIAL_TIMEOUT_MS) {
      decline()
      return
    }
    if (signal) {
      unansweredMsByAttempt.set(signal, unansweredMs)
    }
    finish(undefined)
  }
  timer = setTimeout(decline, SSH_CREDENTIAL_TIMEOUT_MS)
  pendingRequests.set(requestId, {
    targetId,
    resolve: (value) => {
      if (value === null) {
        decline()
        return
      }
      if (signal) {
        unansweredMsByAttempt.delete(signal)
      }
      finish(value)
    },
    close: () => finish(null)
  })
  if (signal?.aborted) {
    finish(null)
    return promise
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  abandoned?.addEventListener('abort', onAbandoned, { once: true })

  if (userAskpass) {
    void runUserAskpass(userAskpass, helperRun.signal).then((value) =>
      // No answer is no decline: the caller asks again with Orca's dialog.
      value === null ? finish(undefined) : submitCredential({ requestId, value })
    )
    return promise
  }
  if (
    !sshDesktopHost().publish('ssh:credential-request', { requestId, targetId, kind, detail, echo })
  ) {
    finish(null)
  }
  return promise
}

export function submitCredential(args: { requestId: string; value: string | null }): void {
  pendingRequests.get(args.requestId)?.resolve(args.value)
}
