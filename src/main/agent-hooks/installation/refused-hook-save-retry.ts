import { statSync } from 'node:fs'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { withoutSyncWindowsRetry } from '../../../shared/file-write/windows-retry-file-operations'
import type { HookInstallFailureStep } from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { fileErrorPath } from '../../filesystem/file-write-error'
import {
  runInstaller,
  type ManagedAgentHookInstallOptions,
  type ManagedAgentHookInstaller
} from './managed-agent-hook-registry'
import { recordManagedAgentHookOutcomes } from './managed-agent-hook-status-report'

const RETRY_DELAYS_MS = [10_000, 60_000, 300_000] as const
type Outcome = 'saved' | 'refused' | 'stopped'
type Sink = (a: AgentHookTarget, s: HookInstallFailureStep, o: Outcome, t: number) => void
let retriedSink: Sink | null = null
export const setRefusedHookSaveRetriedSink = (sink: Sink | null): void => {
  retriedSink = sink
}

const isRefused = (c: unknown): boolean => c === 'EPERM' || c === 'EACCES' || c === 'EBUSY'
const isReadOnly = (path: string): boolean => {
  try {
    return Boolean(path) && (statSync(path).mode & 0o200) === 0
  } catch {
    return false
  }
}

export function classifyHookInstallError(
  error: unknown,
  fallback?: { errorCode?: string; configPath: string }
) {
  if (error === undefined && fallback) {
    const step = isReadOnly(fallback.configPath) ? ('read_only' as const) : ('other' as const)
    return { code: fallback.errorCode ?? 'unknown', target: 'other' as const, step }
  }
  const code = errnoCodeOrUnknown(error)
  const path = fileErrorPath(error)
  const obj = typeof error === 'object' && error !== null ? error : null
  const target: 'settings' | 'script' | 'other' =
    obj && 'path' in obj && obj.path === '' ? 'script' : path ? 'settings' : 'other'
  const syscall = obj && 'syscall' in obj && typeof obj.syscall === 'string' ? obj.syscall : ''
  const dest = obj && 'dest' in obj && typeof obj.dest === 'string' ? obj.dest : ''
  const raw: HookInstallFailureStep =
    syscall === 'mkdir'
      ? 'folder'
      : syscall === 'open' || syscall === 'write'
        ? 'temp'
        : syscall === 'rename' && !dest.endsWith('.bak')
          ? 'replace'
          : syscall === 'rename' ||
              syscall === 'copyfile' ||
              syscall === 'lstat' ||
              (syscall === 'chmod' && process.platform === 'win32')
            ? 'backup'
            : 'other'
  const readOnly =
    target === 'settings' && isRefused(code) && (raw === 'replace' || raw === 'other')
  return { code, target, step: readOnly && isReadOnly(path) ? ('read_only' as const) : raw }
}

const pending = new Map<AgentHookTarget, (outcome?: Outcome) => void>()
const retryable = (code: unknown, step: string) =>
  process.platform === 'win32' && isRefused(code) && step !== 'read_only'

export async function run(
  entry: ManagedAgentHookInstaller,
  onInstallError: ((agent: AgentHookTarget, error: unknown) => void) | undefined,
  options: ManagedAgentHookInstallOptions,
  serialize: (work: () => Promise<void>) => Promise<void>
) {
  const [agent] = entry
  const attempt = async (onError?: (failedAgent: AgentHookTarget, error: unknown) => void) => {
    let err: unknown
    const status = await runInstaller(
      entry,
      (failedAgent, e) => {
        err = e
        onError?.(failedAgent, e)
      },
      options
    )
    return status.state === 'error'
      ? { status, ...classifyHookInstallError(err, status) }
      : { status, code: undefined, step: 'other' as const }
  }
  const first = await attempt(onInstallError)
  if (first.status.state !== 'error' || !retryable(first.code, first.step)) {
    pending.get(agent)?.('stopped')
    return first.status
  }
  pending.get(agent)?.()
  let tries = 0
  let step = first.step
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = (outcome?: Outcome): void => {
    if (pending.get(agent) !== stop) {
      return
    }
    clearTimeout(timer)
    pending.delete(agent)
    if (outcome) {
      retriedSink?.(agent, step, outcome, tries)
    }
  }
  const arm = (): void => {
    timer = setTimeout(() => {
      void serialize(async () => {
        if (pending.get(agent) !== stop || options.shouldContinue?.() === false) {
          return stop('stopped')
        }
        tries += 1
        const res = await withoutSyncWindowsRetry(() => attempt())
        if (pending.get(agent) !== stop || options.shouldContinue?.() === false) {
          return stop('stopped')
        }
        recordManagedAgentHookOutcomes([res.status])
        if (res.status.state !== 'error') {
          return stop('saved')
        }
        step = res.step
        return retryable(res.code, step) && tries < RETRY_DELAYS_MS.length ? arm() : stop('refused')
      })
    }, RETRY_DELAYS_MS[tries])
    timer.unref?.()
  }
  pending.set(agent, stop)
  arm()
  return first.status
}

export function cancel(agents?: readonly AgentHookTarget[], emitStopped = true): void {
  for (const agent of agents ?? [...pending.keys()]) {
    pending.get(agent)?.(emitStopped ? 'stopped' : undefined)
  }
}
