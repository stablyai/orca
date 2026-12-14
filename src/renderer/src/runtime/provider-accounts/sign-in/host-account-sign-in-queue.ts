import type {
  HostAccountSignInProvider,
  HostAccountSignInStatus
} from '../../../../../shared/agent-accounts/host-account-sign-in-types'

export type QueueStopReason =
  | 'cancelled'
  | 'busy'
  | 'ownerLost'
  | 'unconfirmedCancel'
  | 'pairingChanged'
  | 'disconnected'
  | 'hostChanged'
  | 'unsupported'

export type QueueSignInRow = {
  provider: HostAccountSignInProvider
  accountId: string
  expectedIdentity: string
}

export type DeferredSelectionIntent = {
  provider: HostAccountSignInProvider
  targetAccountId: string
  selectionRevision: number
}

export type HostAccountSignInQueueSnapshot = {
  environmentId: string
  status: 'idle' | 'running' | 'stopped' | 'completed'
  stopReason: QueueStopReason | null
  current: (QueueSignInRow & { ordinal: number }) | null
  total: number
  prompt: HostAccountSignInStatus | null
  settled: { succeeded: number; skipped: number; failed: number }
  failures: Record<string, string>
}

export type HostAccountSignInQueueDeps = {
  environmentId: string
  checkHost: () => { ok: true } | { ok: false; reason: QueueStopReason }
  checkRow: (row: QueueSignInRow) => 'pending' | 'done' | 'removed' | 'unsupported'
  signIn: (provider: HostAccountSignInProvider, accountId: string) => Promise<void>
  submitCode: (provider: HostAccountSignInProvider, code: string) => Promise<void>
  cancel: (provider: HostAccountSignInProvider) => Promise<boolean>
  readPrompt: (provider: HostAccountSignInProvider) => HostAccountSignInStatus | null
  subscribePrompt: (listener: () => void) => () => void
  applyDeferredSelection: (intent: DeferredSelectionIntent) => Promise<boolean>
  classifyError?: (
    error: unknown
  ) => { kind: 'stop'; reason: QueueStopReason } | { kind: 'row'; message: string }
}

const defaultClassify = (
  error: unknown
): { kind: 'stop'; reason: QueueStopReason } | { kind: 'row'; message: string } => {
  const message = error instanceof Error ? error.message : String(error)
  if (/another sign-in|already running|host busy/i.test(message)) {
    return { kind: 'stop', reason: 'busy' }
  }
  if (/owner|ownership|superseded/i.test(message)) {
    return { kind: 'stop', reason: 'ownerLost' }
  }
  if (/re-?pair|pairing/i.test(message)) {
    return { kind: 'stop', reason: 'pairingChanged' }
  }
  if (/disconnect|socket closed|connection lost/i.test(message)) {
    return { kind: 'stop', reason: 'disconnected' }
  }
  return { kind: 'row', message }
}

/** In-memory serial sign-in queue and session-only deferred selection for one pinned paired host. */
export function createHostAccountSignInQueue(deps: HostAccountSignInQueueDeps) {
  const classify = deps.classifyError ?? defaultClassify
  const listeners = new Set<() => void>()
  const knownRows = new Map<string, QueueSignInRow>()
  const deferred = new Map<HostAccountSignInProvider, DeferredSelectionIntent>()
  let runSeq = 0
  let flowSeq = 0
  let activeRun = 0
  let activeFlow = 0
  let tail: QueueSignInRow[] = []
  let intent: 'run' | 'skip' | 'cancel' = 'run'
  const readIntent = (): 'run' | 'skip' | 'cancel' => intent
  let unsubPrompt: (() => void) | null = null
  let snap: HostAccountSignInQueueSnapshot = {
    environmentId: deps.environmentId,
    status: 'idle',
    stopReason: null,
    current: null,
    total: 0,
    prompt: null,
    settled: { succeeded: 0, skipped: 0, failed: 0 },
    failures: {}
  }
  const emit = (next: Partial<HostAccountSignInQueueSnapshot>) => {
    snap = { ...snap, ...next }
    for (const l of listeners) {
      l()
    }
  }
  const finish = (
    status: 'stopped' | 'completed',
    stopReason: QueueStopReason | null,
    clearDef: boolean
  ) => {
    unsubPrompt?.()
    unsubPrompt = null
    tail = []
    activeRun = 0
    activeFlow = 0
    if (clearDef) {
      deferred.clear()
    }
    emit({ status, stopReason, current: null, prompt: null })
  }

  const runLoop = async (myRun: number, total: number) => {
    let ordinal = 0
    while (tail.length > 0 && myRun === activeRun) {
      const host = deps.checkHost()
      if (!host.ok) {
        finish('stopped', host.reason, true)
        return
      }
      const row = tail.shift()!
      ordinal += 1
      const state = deps.checkRow(row)
      if (state === 'done' || state === 'removed') {
        continue
      }
      if (state === 'unsupported') {
        finish('stopped', 'unsupported', true)
        return
      }
      const myFlow = ++flowSeq
      activeFlow = myFlow
      intent = 'run'
      emit({ current: { ...row, ordinal }, total, prompt: deps.readPrompt(row.provider) })
      try {
        await deps.signIn(row.provider, row.accountId)
        if (myRun !== activeRun || myFlow !== activeFlow) {
          return
        }
        const { [row.accountId]: _drop, ...rest } = snap.failures
        emit({
          settled: { ...snap.settled, succeeded: snap.settled.succeeded + 1 },
          failures: rest
        })
        const def = deferred.get(row.provider)
        if (
          readIntent() !== 'cancel' &&
          def?.targetAccountId === row.accountId &&
          deps.checkHost().ok
        ) {
          deferred.delete(row.provider)
          await deps.applyDeferredSelection(def).catch(() => false)
        }
        if (readIntent() === 'cancel') {
          finish('stopped', 'cancelled', true)
          return
        }
      } catch (err) {
        if (myRun !== activeRun || myFlow !== activeFlow) {
          return
        }
        if (readIntent() === 'cancel') {
          finish('stopped', 'cancelled', true)
          return
        }
        if (readIntent() === 'skip') {
          emit({ settled: { ...snap.settled, skipped: snap.settled.skipped + 1 } })
          continue
        }
        const c = classify(err)
        if (c.kind === 'stop') {
          finish('stopped', c.reason, true)
          return
        }
        emit({
          settled: { ...snap.settled, failed: snap.settled.failed + 1 },
          failures: { ...snap.failures, [row.accountId]: c.message }
        })
      }
    }
    if (myRun === activeRun) {
      finish('completed', null, false)
    }
  }

  const start = (
    rows: readonly QueueSignInRow[],
    deferredSelections?: readonly DeferredSelectionIntent[]
  ): Promise<void> => {
    if (snap.status === 'running') {
      return Promise.reject(new Error('A sign-in queue is already running for this host.'))
    }
    for (const r of rows) {
      knownRows.set(r.accountId, r)
    }
    if (deferredSelections) {
      deferred.clear()
      for (const d of deferredSelections) {
        deferred.set(d.provider, d)
      }
    }
    const myRun = ++runSeq
    activeRun = myRun
    tail = [...rows]
    intent = 'run'
    unsubPrompt?.()
    unsubPrompt = deps.subscribePrompt(() => {
      if (myRun === activeRun && snap.current) {
        emit({ prompt: deps.readPrompt(snap.current.provider) })
      }
    })
    emit({
      status: 'running',
      stopReason: null,
      current: null,
      total: rows.length,
      prompt: null,
      settled: { succeeded: 0, skipped: 0, failed: 0 }
    })
    return runLoop(myRun, rows.length)
  }

  const requestCancel = async (mode: 'skip' | 'cancel'): Promise<void> => {
    if (snap.status !== 'running') {
      return
    }
    if (mode === 'cancel') {
      tail = []
      deferred.clear()
      if (!snap.current) {
        finish('stopped', 'cancelled', true)
        return
      }
    }
    if (!snap.current) {
      return
    }
    intent = mode
    const myRun = activeRun
    const myFlow = activeFlow
    try {
      await deps.cancel(snap.current.provider)
    } catch {
      if (myRun === activeRun && myFlow === activeFlow) {
        finish('stopped', 'unconfirmedCancel', true)
      }
    }
  }

  return {
    getSnapshot: (): HostAccountSignInQueueSnapshot => snap,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start,
    retry(accountId: string): Promise<void> {
      const row = knownRows.get(accountId)
      return row ? start([row]) : Promise.reject(new Error('Unknown account for retry.'))
    },
    submitCode(code: string): Promise<void> {
      if (snap.status !== 'running' || !snap.current || readIntent() !== 'run') {
        return Promise.reject(new Error('No active sign-in prompt for this host.'))
      }
      return deps.submitCode(snap.current.provider, code)
    },
    skip: () => requestCancel('skip'),
    cancel: () => requestCancel('cancel')
  }
}
