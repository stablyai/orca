import { isAgentHookInstallFailure } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorStatus } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { reportAgentHookFailure } from '../../../agent-hooks/installation/agent-hook-failure-sink'
import {
  captureAgentHookLaunch,
  pendingCodexHookRemoval
} from '../../../agent-hooks/installation/agent-hook-launch-state'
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

export type CodexHookAccountHomes = { mirrored?: string[]; inPlace?: string[] }

type ReconcileConfig = {
  isEnabled: () => boolean
  isAdmitted?: () => boolean
  resolveAccountHomes?: () => CodexHookAccountHomes | Promise<CodexHookAccountHomes | undefined>
  prepareManagedHome?: (home: string) => Promise<HookStatus>
  /** Next native pane's CODEX_HOME; null for ~/.codex, throws while unknown. */
  resolveLaunchHome: () => string | null
}

type ReconcileRequest = {
  /** Allow the first Codex launch to replace older builds' entries. */
  convertOlderForms?: boolean
  /** Force ~/.codex for launches such as resumes that bypass the selected home. */
  realHomeLaunch?: boolean
}

// CLI processes leave reconciliation to app main.
let config: ReconcileConfig | null = null
let pathReady: Promise<unknown> = Promise.resolve()
let running: Promise<HookResult> | null = null
let pendingPass: { realHomeLaunch: boolean; isCurrent: () => boolean } | undefined
// Retain conversion requests while hooks are off or another home is selected.
let convertRequested = false
let prepareManagedRequested: (() => boolean) | undefined
let managedRepair: Promise<HookResult> = Promise.resolve(undefined)
// Leave room in the launch's 3s budget to write stopgap approvals.
const ANSWER_WAIT_MS = 500

export function captureCodexHookLaunch(isWsl = false): () => boolean {
  return captureAgentHookLaunch('codex', isWsl)
}

/** Only a launch after a rapid Off/On needs to wait for earlier cleanup. */
export function waitForCodexHookRemoval(): Promise<boolean> | undefined {
  const removing = pendingCodexHookRemoval()
  return (
    removing &&
    withTimeout(removing.then(captureCodexHookLaunch()), CODEX_HOOK_LAUNCH_WAIT_MS, false)
  )
}

/** Register launch dependencies without probing Codex or modifying its settings. */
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
  startCodexHookHashLookup(pathReady, Promise.all([pathReady, startAfter.catch(() => {})]))
  convertRequested = true
}

/** Concurrent calls request another pass; reconciliation failures are logged. */
export function reconcileCodexHooks(request: ReconcileRequest = {}): Promise<HookResult> {
  if (!pendingPass?.isCurrent()) {
    pendingPass = { realHomeLaunch: false, isCurrent: captureCodexHookLaunch() }
  }
  pendingPass.realHomeLaunch ||= request.realHomeLaunch === true
  if (request.convertOlderForms) {
    convertRequested = true
    prepareManagedRequested = pendingPass.isCurrent
  }
  if (!running) {
    running = pathReady.then(runUntilSettled)
  }
  // Launches join only the real-home pass. Explicit repairs also wait for the account.
  const previous = managedRepair
  return request.convertOlderForms && config?.isAdmitted?.()
    ? running.then((result) =>
        managedRepair === previous
          ? previous.then(() => result)
          : managedRepair.then((repair) => repair ?? result)
      )
    : running
}

/** Bound reconciliation waits so real-home launches can proceed. */
export function reconcileCodexHooksForLaunch(): Promise<HookResult> {
  if (!config?.isEnabled()) {
    return Promise.resolve(undefined)
  }
  return withTimeout(
    reconcileCodexHooks({ realHomeLaunch: true }),
    CODEX_HOOK_LAUNCH_WAIT_MS,
    undefined
  )
}

export async function resolveCodexHookAccountHomes(): Promise<CodexHookAccountHomes | undefined> {
  // Opt-out also covers account homes populated before we tracked hook choices.
  return config?.resolveAccountHomes?.()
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

function scheduleAccountRepair(): void {
  const current = config
  if (!prepareManagedRequested?.() || !current?.isAdmitted?.() || !current.isEnabled()) {
    return
  }
  const home = resolveHome(current)
  if (home.kind === 'managed' && current.prepareManagedHome) {
    const isCurrent = prepareManagedRequested
    prepareManagedRequested = undefined
    managedRepair = managedRepair
      .then(async () => {
        if (!isCurrent() || !current.isEnabled()) {
          return undefined
        }
        const status = await current.prepareManagedHome?.(home.path)
        if (process.platform === 'win32' && status?.state === 'installed' && current.isEnabled()) {
          const placeIfFound = (answer: CodexHookAnswer | null): void => {
            if (answer?.kind === 'hashes' && isCurrent() && current.isEnabled()) {
              void placeWindowsHookPostProgram(() => isCurrent() && current.isEnabled())
            }
          }
          void findCodexAnswer(placeIfFound)
            .then(placeIfFound)
            .catch(() => {})
        }
        return failureIn(home, status)
      })
      .catch((error: unknown) => {
        console.warn('[codex-hook-reconcile] Codex account repair failed:', error)
        return failureIn(home, errorStatus('codex', error))
      })
  }
}

async function runUntilSettled(): Promise<HookResult> {
  let result: HookStatus = undefined
  while (pendingPass?.isCurrent()) {
    const { realHomeLaunch, isCurrent } = pendingPass
    pendingPass = undefined
    try {
      result = await reconcileOnce(realHomeLaunch, isCurrent, result)
    } catch (error) {
      console.warn('[codex-hook-reconcile] Codex hook reconcile failed:', error)
      result = errorStatus('codex', error)
      if (isCurrent() && config?.isEnabled()) {
        reportAgentHookFailure('setup', 'codex', result)
      }
    }
  }
  // Clear running without yielding so new requests cannot join a finished run.
  pendingPass = undefined
  running = null
  scheduleAccountRepair()
  return failureIn({ kind: 'real' }, result)
}

async function reconcileOnce(
  realHomeLaunch: boolean,
  isCurrent: () => boolean,
  previous: HookStatus
): Promise<HookStatus> {
  const current = config
  if (!current?.isEnabled()) {
    return
  }
  if (!realHomeLaunch && resolveHome(current).kind !== 'real') {
    // Nothing ran for the real home, so its last failure still stands.
    return previous
  }
  const isEnabled = () => isCurrent() && current.isEnabled()
  const removing = realHomeLaunch && pendingCodexHookRemoval()
  if (removing) {
    await removing
    if (!isEnabled()) {
      return
    }
  }
  const answer = await findCodexAnswer(() => {
    if (isEnabled()) {
      void reconcileCodexHooks({ realHomeLaunch })
    }
  })
  if (
    !isEnabled() ||
    answer?.kind === 'refused' ||
    (answer?.kind === 'pending' && answer.codexMissing)
  ) {
    return
  }
  const convertOlderForms = convertRequested
  convertRequested = false
  const status = await reconcileRealHomeCodexHookEntries({
    hashes: answer?.kind === 'hashes' ? answer.hashes : null,
    isEnabled,
    convertOlderForms
  })
  if (status && isAgentHookInstallFailure(status) && isEnabled()) {
    reportAgentHookFailure('setup', 'codex', status)
  } else if (answer?.kind === 'hashes' && isEnabled() && status?.state !== 'error') {
    void placeWindowsHookPostProgram(isEnabled)
  }
  return status
}

async function findCodexAnswer(
  onSlowLookup: (answer: CodexHookAnswer) => void
): Promise<CodexHookAnswer | null> {
  const codexPath = await resolveAppCodexPath()
  const lookup = resolveCodexHookAnswer(codexPath)
  const live = await withTimeout<CodexHookAnswer | null>(lookup, ANSWER_WAIT_MS, null)
  if (!live) {
    // Replace stopgap approvals once Codex's answer arrives.
    void lookup.then(onSlowLookup)
  }
  // Reuse Codex's saved answer so a slow startup probe does not disturb existing hooks.
  return live && live.kind !== 'pending' ? live : readKnownCodexHookAnswerAsync(codexPath)
}

export const _internals = {
  resetForTesting(): void {
    config = null
    pathReady = Promise.resolve()
    running = null
    pendingPass = undefined
    prepareManagedRequested = undefined
    convertRequested = false
    managedRepair = Promise.resolve(undefined)
  },
  async settledForTesting(): Promise<void> {
    while (running) {
      await running
    }
    await managedRepair
  }
}
