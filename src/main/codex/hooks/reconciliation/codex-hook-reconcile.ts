import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorStatus } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  CODEX_HOOK_LAUNCH_WAIT_MS,
  readKnownCodexHookAnswerAsync,
  resolveAppCodexPath,
  resolveCodexHookAnswer,
  startCodexHookHashLookup
} from '../../trust/hooks/codex-hook-hash-lookup'
import type { CodexHookAnswer } from '../../trust/hooks/codex-hook-trust-derivation'
import { reconcileRealHomeCodexHookEntries } from './codex-real-home-hook-install'

type ReconcileResult = AgentHookInstallStatus | 'script-written' | void

type ReconcileConfig = {
  isEnabled: () => boolean
  onDisabled?: () => void
  isAdmitted?: () => boolean
  resolveAccountHomes?: () => string[]
  prepareManagedHome?: (home: string) => Promise<ReconcileResult>
  /** Next native pane's CODEX_HOME; null for ~/.codex, throws while unknown. */
  resolveLaunchHome: () => string | null
}

type ReconcileRequest = {
  /** Only app start or explicit enablement may replace older builds' entries. */
  convertOlderForms?: boolean
  /** Force ~/.codex for launches such as resumes that bypass the selected home. */
  realHomeLaunch?: boolean
}

// CLI processes leave reconciliation to app main.
let config: ReconcileConfig | null = null
// Releases a startup run still held for `startAfter`, so a launch never waits on it.
let releaseStartup: (() => void) | null = null
let running: Promise<ReconcileResult> | null = null
let rerun = false
// Retain conversion requests while hooks are off or another home is selected.
let convertRequested = false
let prepareManagedRequested = false
let managedRepair: Promise<ReconcileResult> = Promise.resolve()
// Consume launch requests on the next run; their launch proceeds even if reconciliation cannot.
let realHomeLaunchRequested = false
// Until its file pass, a run may still settle on a Codex an install or upgrade has since moved.
let findingCodexAnswer = false

// Leave room in the launch's 3s budget to write stopgap approvals.
const ANSWER_WAIT_MS = 500

/** Start app-main hash lookup and reconciliation after shell PATH hydration and `startAfter`. */
export function startCodexHooks({
  pathReady: hydrating,
  startAfter = Promise.resolve(),
  ...appConfig
}: ReconcileConfig & {
  pathReady: Promise<unknown>
  /** Hold background work for host readiness or first paint; launches never wait on it. */
  startAfter?: Promise<unknown>
}): void {
  const pathReady = hydrating.catch(() => {})
  config = appConfig
  const released = Promise.withResolvers<void>()
  releaseStartup = released.resolve
  const ready = Promise.all([
    pathReady,
    Promise.race([startAfter.catch(() => {}), released.promise])
  ])
  startCodexHookHashLookup(pathReady, ready)
  // Warm the hash cache before the first managed launch.
  void ready.then(() => (appConfig.isEnabled() ? resolveCodexHookAnswer() : undefined))
  // Early launches must join this run and wait for PATH hydration.
  void reconcileAfter(ready, { convertOlderForms: true })
}

/** Concurrent calls request another pass; reconciliation failures are logged. */
export function reconcileCodexHooks(request: ReconcileRequest = {}): Promise<ReconcileResult> {
  releaseStartup?.()
  return reconcileAfter(Promise.resolve(), request)
}

function reconcileAfter(
  ready: Promise<unknown>,
  request: ReconcileRequest
): Promise<ReconcileResult> {
  prepareManagedRequested ||= request.convertOlderForms === true
  convertRequested ||= request.convertOlderForms === true
  realHomeLaunchRequested ||= request.realHomeLaunch === true
  if (running) {
    rerun = true
  } else {
    running = ready.then(runUntilSettled)
  }
  // Launches join only the real-home pass. Explicit repairs also wait for the account.
  if (!request.convertOlderForms || !config?.isAdmitted?.()) {
    return running
  }
  const previous = managedRepair
  return running.then((result) =>
    managedRepair === previous ? managedRepair.then(() => result) : managedRepair
  )
}

export function scheduleCodexHookReconcile(): void {
  releaseStartup?.()
  // One run already reads after the spawn; coalesce calls from its multiple env builders.
  if (config && (!running || findingCodexAnswer)) {
    void reconcileCodexHooks()
  }
}

/** Bound reconciliation waits so real-home launches can proceed. */
export function reconcileCodexHooksForLaunch(): Promise<ReconcileResult> {
  return withTimeout(
    reconcileCodexHooks({ realHomeLaunch: true }),
    CODEX_HOOK_LAUNCH_WAIT_MS,
    undefined
  )
}

export function resolveCodexHookAccountHomes(): string[] {
  return config?.isAdmitted?.() ? (config.resolveAccountHomes?.() ?? []) : []
}

/** Status follows the next native pane's home; CLI processes default to ~/.codex. */
export function resolveCodexHookStatusHome(): CodexHookHomeChoice {
  return resolveHome(config)
}

type CodexHookHomeChoice =
  | { kind: 'real' }
  | { kind: 'managed'; path: string }
  | { kind: 'unknown' }

// Status and reconciliation must agree on the active home.
function resolveHome(current: ReconcileConfig | null): CodexHookHomeChoice {
  if (!current) {
    return { kind: 'real' }
  }
  try {
    const path = current.resolveLaunchHome()
    return path === null ? { kind: 'real' } : { kind: 'managed', path }
  } catch {
    return { kind: 'unknown' }
  }
}

function scheduleAccountRepair(): void {
  const current = config
  if (!prepareManagedRequested || !current?.isAdmitted?.() || !current.isEnabled()) {
    return
  }
  const home = resolveHome(current)
  if (home.kind === 'managed' && current.prepareManagedHome) {
    prepareManagedRequested = false
    managedRepair = managedRepair
      .then(() => current.prepareManagedHome?.(home.path))
      .catch((error: unknown) => {
        console.warn('[codex-hook-reconcile] Codex account repair failed:', error)
        return errorStatus('codex', error)
      })
  }
}

async function runUntilSettled(): Promise<ReconcileResult> {
  let scriptWritten = false
  const onScriptWritten = () => {
    scriptWritten = true
  }
  for (;;) {
    rerun = false
    const realHomeLaunch = realHomeLaunchRequested
    realHomeLaunchRequested = false
    let result: ReconcileResult
    try {
      result = await reconcileOnce(realHomeLaunch, onScriptWritten)
    } catch (error) {
      console.warn('[codex-hook-reconcile] Codex hook reconcile failed:', error)
      result = errorStatus('codex', error)
    }
    // Clear running without yielding so new requests cannot join a finished run.
    if (!rerun) {
      running = null
      scheduleAccountRepair()
      return result ?? (scriptWritten ? 'script-written' : undefined)
    }
  }
}

async function reconcileOnce(
  realHomeLaunch: boolean,
  onScriptWritten: () => void
): Promise<ReconcileResult> {
  const current = config
  if (!current?.isEnabled()) {
    current?.onDisabled?.()
    return
  }
  if (!realHomeLaunch && resolveHome(current).kind !== 'real') {
    return
  }
  findingCodexAnswer = true
  let answer: CodexHookAnswer | null
  try {
    answer = await findCodexAnswer(realHomeLaunch)
  } finally {
    findingCodexAnswer = false
  }
  if (answer?.kind === 'refused' || (answer?.kind === 'pending' && answer.codexMissing)) {
    return
  }
  const convertOlderForms = convertRequested
  convertRequested = false
  return await reconcileRealHomeCodexHookEntries({
    hashes: answer?.kind === 'hashes' ? answer.hashes : null,
    isEnabled: () => current.isEnabled(),
    convertOlderForms,
    onScriptWritten
  })
}

async function findCodexAnswer(realHomeLaunch: boolean): Promise<CodexHookAnswer | null> {
  // Every native spawn runs this; resolve once (#35565).
  const codexPath = await resolveAppCodexPath()
  const lookup = resolveCodexHookAnswer(codexPath)
  const live = await withTimeout<CodexHookAnswer | null>(lookup, ANSWER_WAIT_MS, null)
  if (!live) {
    // Replace stopgap approvals once Codex's answer arrives.
    void lookup.then(() => reconcileCodexHooks({ realHomeLaunch }))
  }
  // Reuse Codex's saved answer so a slow startup probe does not disturb existing hooks.
  return live && live.kind !== 'pending' ? live : readKnownCodexHookAnswerAsync(codexPath)
}

export const _internals = {
  resetForTesting(): void {
    config = null
    releaseStartup = null
    running = null
    rerun = false
    convertRequested = false
    prepareManagedRequested = false
    managedRepair = Promise.resolve()
    realHomeLaunchRequested = false
    findingCodexAnswer = false
  },
  async settledForTesting(): Promise<void> {
    while (running) {
      await running
    }
    await managedRepair
  }
}
