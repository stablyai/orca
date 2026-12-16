/** One in-flight create's identity: its environment, worktree, and page. */
export type WebRuntimeBrowserCreateCancellationKey = {
  environmentId: string
  worktreeId: string
  remotePageId: string
}

// In-flight creates only, keyed by the create's own identity. An entry exists
// solely between registration and clear, overwritten never: re-registering a
// page this create already owns must not erase a recorded user close.
const userClosedCreates = new Map<string, boolean>()

function cancellationKey(args: WebRuntimeBrowserCreateCancellationKey): string {
  return `${args.environmentId}\0${args.worktreeId}\0${args.remotePageId}`
}

/** Track an in-flight create under one of its page ids (provisional, then its created id). */
export function registerWebRuntimeBrowserCreate(
  args: WebRuntimeBrowserCreateCancellationKey
): void {
  const key = cancellationKey(args)
  if (!userClosedCreates.has(key)) {
    userClosedCreates.set(key, false)
  }
}

/** Record an explicit user close. Only a tracked create can record one, so closing an ordinary tab leaves no state behind. */
export function recordWebRuntimeBrowserCreateUserClose(
  args: WebRuntimeBrowserCreateCancellationKey
): boolean {
  const key = cancellationKey(args)
  if (!userClosedCreates.has(key)) {
    return false
  }
  userClosedCreates.set(key, true)
  return true
}

type WebRuntimeBrowserCreateIdentity = {
  environmentId: string
  worktreeId: string
  provisionalPageId: string
  createdPageId?: string | null
}

/** Every page id this create may be closed by: its provisional id, then the host-assigned one once known. */
export function webRuntimeBrowserCreateCancellationKeys(
  args: WebRuntimeBrowserCreateIdentity
): WebRuntimeBrowserCreateCancellationKey[] {
  return [
    {
      environmentId: args.environmentId,
      worktreeId: args.worktreeId,
      remotePageId: args.provisionalPageId
    },
    ...(args.createdPageId
      ? [
          {
            environmentId: args.environmentId,
            worktreeId: args.worktreeId,
            remotePageId: args.createdPageId
          }
        ]
      : [])
  ]
}

/** True when the user explicitly closed this create's page; snapshot adoption never records a close. */
export function hasWebRuntimeBrowserCreateUserClose(
  args: readonly WebRuntimeBrowserCreateCancellationKey[]
): boolean {
  return args.some((key) => userClosedCreates.get(cancellationKey(key)) === true)
}

/** True when this create's page was explicitly closed by the user under either of its ids. */
export function hasWebRuntimeBrowserCreateExplicitUserClose(
  identity: Omit<WebRuntimeBrowserCreateIdentity, 'createdPageId'>,
  createdPageId?: string | null
): boolean {
  return hasWebRuntimeBrowserCreateUserClose(
    webRuntimeBrowserCreateCancellationKeys({ ...identity, createdPageId })
  )
}

/** Drop a settled create's tracking so no cancellation state outlives it. */
export function clearWebRuntimeBrowserCreate(
  args: readonly WebRuntimeBrowserCreateCancellationKey[]
): void {
  for (const key of args) {
    userClosedCreates.delete(cancellationKey(key))
  }
}

/** Drop a settled create's tracking under either of its page ids. */
export function clearWebRuntimeBrowserCreateFor(
  identity: Omit<WebRuntimeBrowserCreateIdentity, 'createdPageId'>,
  createdPageId?: string | null
): void {
  clearWebRuntimeBrowserCreate(
    webRuntimeBrowserCreateCancellationKeys({ ...identity, createdPageId })
  )
}
