// Probes whether the host `agy` binary supports `agy acp --process-per-session`, isolating each
// session's workspace context on Orca's shared ACP server while keeping older binaries compatible.
import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { PromiseSettlementWaiters } from '../../shared/concurrency/promise-settlement-waiters'
import {
  resolveProcessPerSessionTarget,
  type AntigravityProcessPerSessionTargetInput
} from './antigravity-process-per-session-target'

const AGY_PROCESS_PER_SESSION_FLAG = '--process-per-session'

const HELP_PROBE_TIMEOUT_MS = 5_000
const HELP_PROBE_MAX_OUTPUT_BYTES = 64 * 1024
const MAX_PROBE_CACHE_ENTRIES = 32
const UNANSWERED_COOLDOWN_MS = 3_000
const PROCESS_PER_SESSION_HELP_RE = /(?:^|[\s,])--process-per-session(?=$|[\s,=])/m
const ACP_HELP_SIGNATURE_RE =
  /\bUsage:\s+\S+\s+acp\b|\bAgent Client Protocol\b|\b--gemini[-_]dir\b/i
const PROCESS_PER_SESSION_ARG_RE = /^--?process[-_]per[-_]session(?:=|$)/

type AntigravityProcessPerSessionStatus = 'supported' | 'unsupported' | 'unanswered' | 'missing'

type AntigravityProcessPerSessionProbeInput = AntigravityProcessPerSessionTargetInput

type HelpRunner = (spec: ProcessSpec) => Promise<ProcessResult>
type CachedSupport = { identity: string; status: 'supported' | 'unsupported' }
type CooldownEntry = { identity: string; untilMs: number }
type InFlightProbe = {
  readonly controller: AbortController
  readonly waiters: PromiseSettlementWaiters<'supported' | 'unsupported' | 'unanswered'>
  readonly done: Promise<void>
  settled: boolean
}

const supportCache = new Map<string, CachedSupport>()
const unansweredCooldown = new Map<string, CooldownEntry>()
const inFlightProbes = new Map<string, InFlightProbe>()

function abortErrorFor(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

function hasProcessPerSessionArg(args: readonly string[], startIndex: number): boolean {
  for (let i = startIndex; i < args.length; i += 1) {
    const token = args[i]!
    if (token === '--') {
      return false
    }
    if (PROCESS_PER_SESSION_ARG_RE.test(token)) {
      return true
    }
  }
  return false
}

function injectAntigravityProcessPerSessionArg(args: readonly string[], prefixCount = 0): string[] {
  if (args[prefixCount] !== 'acp' || hasProcessPerSessionArg(args, prefixCount + 1)) {
    return [...args]
  }
  return [
    ...args.slice(0, prefixCount + 1),
    AGY_PROCESS_PER_SESSION_FLAG,
    ...args.slice(prefixCount + 1)
  ]
}

function setBoundedEntry<T>(map: Map<string, T>, key: string, entry: T): void {
  if (map.has(key)) {
    map.delete(key)
  } else if (map.size >= MAX_PROBE_CACHE_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
  map.set(key, entry)
}

async function runHelpProbe(
  executable: string,
  input: AntigravityProcessPerSessionProbeInput,
  run: HelpRunner,
  signal: AbortSignal
): Promise<'supported' | 'unsupported' | 'unanswered'> {
  const prefixArgs = input.prefixArgs ?? []
  const env = { ...(input.env ?? process.env), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
  let result: ProcessResult
  try {
    result = await run({
      program: executable,
      args: [...prefixArgs, 'acp', '--help'],
      ...(input.cwd ? { cwd: input.cwd } : {}),
      env,
      signal,
      terminationBarrier: true,
      timeoutMs: HELP_PROBE_TIMEOUT_MS,
      maxOutputBytes: HELP_PROBE_MAX_OUTPUT_BYTES,
      killOnOutputLimit: true
    })
  } catch {
    return 'unanswered'
  }
  if (
    signal.aborted ||
    result.timedOut ||
    result.outputTruncated ||
    (result.code !== 0 && result.code !== 2)
  ) {
    return 'unanswered'
  }
  const output = `${result.stdout}\n${result.stderr}`
  if (PROCESS_PER_SESSION_HELP_RE.test(output)) {
    return 'supported'
  }
  return ACP_HELP_SIGNATURE_RE.test(output) ? 'unsupported' : 'unanswered'
}

async function probeAntigravityProcessPerSession(
  input: AntigravityProcessPerSessionProbeInput,
  run: HelpRunner = runProcess,
  now: () => number = Date.now
): Promise<AntigravityProcessPerSessionStatus> {
  if (input.signal?.aborted) {
    throw abortErrorFor(input.signal)
  }
  const target = await resolveProcessPerSessionTarget(input)
  if (target.status === 'missing') {
    return 'missing'
  }
  if (input.signal?.aborted) {
    throw abortErrorFor(input.signal)
  }
  if (target.persistable) {
    const cached = supportCache.get(target.cacheKey)
    if (cached && cached.identity === target.identity) {
      return cached.status
    }
  }
  const cooldown = unansweredCooldown.get(target.cacheKey)
  if (cooldown && cooldown.identity === target.identity && now() < cooldown.untilMs) {
    return 'unanswered'
  }
  const inFlightKey = `${target.cacheKey}\0${target.identity}`
  let entry = inFlightProbes.get(inFlightKey)
  if (!entry) {
    const controller = new AbortController()
    let created!: InFlightProbe
    const promise = runHelpProbe(target.executable, input, run, controller.signal)
      .then((status) => {
        created.settled = true
        if (!controller.signal.aborted) {
          if (status === 'unanswered') {
            setBoundedEntry(unansweredCooldown, target.cacheKey, {
              identity: target.identity,
              untilMs: now() + UNANSWERED_COOLDOWN_MS
            })
          } else {
            unansweredCooldown.delete(target.cacheKey)
            if (target.persistable) {
              setBoundedEntry(supportCache, target.cacheKey, {
                identity: target.identity,
                status
              })
            }
          }
        }
        return status
      })
      .finally(() => {
        if (inFlightProbes.get(inFlightKey) === created) {
          inFlightProbes.delete(inFlightKey)
        }
      })
    created = {
      controller,
      waiters: new PromiseSettlementWaiters(promise),
      done: promise.then(
        () => undefined,
        () => undefined
      ),
      settled: false
    }
    inFlightProbes.set(inFlightKey, created)
    entry = created
  }
  try {
    return await entry.waiters.wait({
      signal: input.signal,
      createAbortError: () => abortErrorFor(input.signal),
      onAbandon: () => {
        if (!entry.settled && entry.waiters.waiterCount === 0 && !entry.controller.signal.aborted) {
          if (inFlightProbes.get(inFlightKey) === entry) {
            inFlightProbes.delete(inFlightKey)
          }
          entry.controller.abort(abortErrorFor(input.signal))
        }
      }
    })
  } catch (error) {
    if (entry.controller.signal.aborted) {
      await entry.done
    }
    throw error
  }
}

/** Adds `--process-per-session` to shared `agy acp` launches; rejects unanswered probes rather than degrading silently. */
export async function resolveAntigravitySharedServerArgs(
  input: {
    command: string
    prefixArgs: readonly string[]
    args: readonly string[]
    env: Readonly<Record<string, string>>
    cwd?: string
    signal?: AbortSignal
  },
  run: HelpRunner = runProcess,
  now: () => number = Date.now
): Promise<readonly string[]> {
  const prefixCount = input.prefixArgs.length
  if (input.args[prefixCount] !== 'acp' || hasProcessPerSessionArg(input.args, prefixCount + 1)) {
    return input.args
  }
  const status = await probeAntigravityProcessPerSession(input, run, now)
  if (status === 'unanswered') {
    throw new Error('Antigravity did not answer whether --process-per-session is supported')
  }
  return status === 'supported'
    ? injectAntigravityProcessPerSessionArg(input.args, prefixCount)
    : input.args
}
