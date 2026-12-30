import { isAgentHookInstallFailure } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorStatus } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { reportAgentHookFailure } from '../../../agent-hooks/installation/agent-hook-failure-sink'
import { placeWindowsHookPostProgram } from '../../../agent-hooks/installation/scripts/windows-hook-post-program'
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

type HookStatus = AgentHookInstallStatus | void
/** Accounts can switch while a repair waits, so a failure names the home it belongs to. */
type HookResult = { status: AgentHookInstallStatus; home: CodexHookHomeChoice } | undefined

type ReconcileConfig = {
  isEnabled: () => boolean
  resolveAccountHomes?: () => string[]
  /** Next native pane's CODEX_HOME; null for ~/.codex, throws while unknown. */
  resolveLaunchHome: () => string | null
}

type ReconcileRequest = {
  convertOlderForms?: boolean
  /** Force ~/.codex for launches such as resumes that bypass the selected home. */
  realHomeLaunch?: boolean
}

// CLI processes leave reconciliation to app main.
let config: ReconcileConfig | null = null
let pathReady: Promise<unknown> = Promise.resolve()
let releaseStartup: (() => void) | null = null
let running: Promise<HookResult> | null = null
let rerun = false
// Retain conversion requests while hooks are off or another home is selected.
let convertRequested = false
// Consume launch requests on the next run; their launch proceeds even if reconciliation cannot.
let realHomeLaunchRequested = false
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
  pathReady = hydrating.catch(() => {})
  config = appConfig
  const released = Promise.withResolvers<void>()
  releaseStartup = released.resolve
  const ready = Promise.all([
    pathReady,
    Promise.race([startAfter.catch(() => {}), released.promise])
  ])
  startCodexHookHashLookup(pathReady, ready)
}

/** Concurrent calls request another pass; reconciliation failures are logged. */
export function reconcileCodexHooks(request: ReconcileRequest = {}): Promise<HookResult> {
  releaseStartup?.()
  return reconcileAfter(pathReady, request)
}

function reconcileAfter(ready: Promise<unknown>, request: ReconcileRequest): Promise<HookResult> {
  convertRequested ||= request.convertOlderForms === true
  realHomeLaunchRequested ||= request.realHomeLaunch === true
  if (running) {
    rerun = true
  } else {
    running = ready.then(runUntilSettled)
  }
  return running
}

/** Bound reconciliation waits so real-home launches can proceed. */
export function reconcileCodexHooksForLaunch(): Promise<HookResult> {
  return withTimeout(
    reconcileCodexHooks({ realHomeLaunch: true, convertOlderForms: true }),
    CODEX_HOOK_LAUNCH_WAIT_MS,
    undefined
  )
}

export function resolveCodexHookAccountHomes(): string[] {
  return config?.resolveAccountHomes?.() ?? []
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

function failureIn(home: CodexHookHomeChoice, status: HookStatus): HookResult {
  return status?.state === 'error' ? { status, home } : undefined
}

async function runUntilSettled(): Promise<HookResult> {
  let result: HookStatus = undefined
  for (;;) {
    rerun = false
    const realHomeLaunch = realHomeLaunchRequested
    realHomeLaunchRequested = false
    try {
      result = await reconcileOnce(realHomeLaunch, result)
    } catch (error) {
      console.warn('[codex-hook-reconcile] Codex hook reconcile failed:', error)
      result = errorStatus('codex', error)
      if (config?.isEnabled()) {
        reportAgentHookFailure('setup', 'codex', result)
      }
    }
    // Clear running without yielding so new requests cannot join a finished run.
    if (!rerun) {
      running = null
      return failureIn({ kind: 'real' }, result)
    }
  }
}

async function reconcileOnce(realHomeLaunch: boolean, previous: HookStatus): Promise<HookStatus> {
  const current = config
  if (!current?.isEnabled()) {
    return
  }
  if (!realHomeLaunch && resolveHome(current).kind !== 'real') {
    // Nothing ran for the real home, so its last failure still stands.
    return previous
  }
  const answer = await findCodexAnswer(realHomeLaunch)
  if (answer?.kind === 'refused' || (answer?.kind === 'pending' && answer.codexMissing)) {
    return
  }
  const convertOlderForms = convertRequested
  convertRequested = false
  const status = await reconcileRealHomeCodexHookEntries({
    hashes: answer?.kind === 'hashes' ? answer.hashes : null,
    isEnabled: () => current.isEnabled(),
    convertOlderForms
  })
  if (status && isAgentHookInstallFailure(status) && current.isEnabled()) {
    reportAgentHookFailure('setup', 'codex', status)
  } else if (answer?.kind === 'hashes' && current.isEnabled() && status?.state !== 'error') {
    void placeWindowsHookPostProgram(() => current.isEnabled())
  }
  return status
}

export function prepareManagedCodexPostProgram(isEnabled: () => boolean): void {
  const placeIfFound = (answer: CodexHookAnswer | null) => {
    if (answer?.kind === 'hashes' && isEnabled()) {
      void placeWindowsHookPostProgram(isEnabled)
    }
  }
  void findCodexAnswer(false, placeIfFound)
    .then(placeIfFound)
    .catch(() => {})
}

async function findCodexAnswer(
  realHomeLaunch: boolean,
  onSlowLookup?: (answer: CodexHookAnswer) => void
): Promise<CodexHookAnswer | null> {
  const codexPath = await resolveAppCodexPath()
  const lookup = resolveCodexHookAnswer(codexPath)
  const live = await withTimeout<CodexHookAnswer | null>(lookup, ANSWER_WAIT_MS, null)
  if (!live) {
    // Replace stopgap approvals once Codex's answer arrives.
    void lookup.then((answer) => {
      if (onSlowLookup) {
        onSlowLookup(answer)
      } else {
        void reconcileCodexHooks({ realHomeLaunch })
      }
    })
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
    realHomeLaunchRequested = false
    pathReady = Promise.resolve()
  },
  async settledForTesting(): Promise<void> {
    while (running) {
      await running
    }
  }
}
