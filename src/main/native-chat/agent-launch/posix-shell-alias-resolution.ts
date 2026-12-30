import { homedir } from 'node:os'
import { posix } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { PromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'
import {
  buildPosixStdoutFence,
  type PosixStdoutFence
} from '#shared/shell/launch/posix-stdout-fence'
import { resolveProfileLoadingShell } from '../../shell-environment/hydrate-shell-path'
import {
  bindShellProbeLifetime,
  spawnShellProbe
} from '../../shell-environment/shell-probe-lifetime'
import {
  isPosixAliasNameCandidate,
  parsePosixAliasBody,
  parsePosixAliasOutput
} from './posix-shell-alias-parser'

const MAX_ALIAS_EXPANSION_DEPTH = 8
const POSIX_ALIAS_PROBE_TIMEOUT_MS = 4_000
const MAX_PROBE_STDOUT_BYTES = 256 * 1024

const SUPPORTED_POSIX_SHELLS = new Set([
  'zsh',
  'bash',
  'sh',
  'dash',
  'ash',
  'ksh',
  'mksh',
  'pdksh',
  'yash'
])

type PosixAliasProbeSpec = Pick<PosixStdoutFence, 'beginMarker' | 'endMarker' | 'readStdout'> & {
  args: string[]
}

type PosixShellAliasResolution =
  | {
      status: 'resolved'
      command: string
      program: string
      prefixArgs: string[]
      envOverrides?: Record<string, string>
    }
  | { status: 'notFound' }
  | { status: 'targetNotFound'; alias: string; targetProgram: string }
  | { status: 'unsupportedSyntax'; alias: string }
  | { status: 'cycle'; alias: string }

type ProbePosixAliasOptions = {
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  signal?: AbortSignal
}

type ResolvePosixShellAliasOptions = {
  resolveExecutable: (program: string, pathOverride?: string) => Promise<string | null>
  shellPath?: string | null
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  signal?: AbortSignal
  lookupAlias?: (aliasName: string) => Promise<string | null>
}

type InFlightAliasProbe = {
  readonly controller: AbortController
  readonly waiters: PromiseSettlementWaiters<string | null>
  settled: boolean
}

// Dedup only concurrent identical probes; clear on settlement so rc edits apply on the next launch.
const inFlightAliasProbes = new Map<string, InFlightAliasProbe>()

function abortErrorFor(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

function aliasLookupCommandForShell(shellName: string): string | null {
  if (!SUPPORTED_POSIX_SHELLS.has(shellName)) {
    return null
  }
  if (shellName === 'zsh') {
    return 'builtin alias -- "$1" 2>/dev/null'
  }
  if (shellName === 'bash') {
    // Login bash skips ~/.bashrc unless sourced from ~/.bash_profile; fall back if not yet defined.
    return 'builtin alias -- "$1" 2>/dev/null || { [ -r "${HOME:-}/.bashrc" ] && . "${HOME:-}/.bashrc" >/dev/null 2>&1; builtin alias -- "$1" 2>/dev/null; }'
  }
  return 'alias "$1" 2>/dev/null'
}

/** Build a fenced, positional-parameter probe for a POSIX shell; returns null for non-POSIX shells. */
export function posixAliasProbeSpec(
  shellPath: string,
  aliasName: string
): PosixAliasProbeSpec | null {
  if (!isPosixAliasNameCandidate(aliasName)) {
    return null
  }
  const trimmedShell = shellPath.trim()
  if (!trimmedShell) {
    return null
  }
  const lookupCommand = aliasLookupCommandForShell(posix.basename(trimmedShell).toLowerCase())
  if (!lookupCommand) {
    return null
  }
  const fence = buildPosixStdoutFence(lookupCommand, 'SHELL_ALIAS')
  return {
    args: ['-lic', fence.command, '_', aliasName],
    beginMarker: fence.beginMarker,
    endMarker: fence.endMarker,
    readStdout: fence.readStdout
  }
}

function hasCompleteFence(stdout: string, spec: PosixAliasProbeSpec): boolean {
  const beginIndex = stdout.lastIndexOf(spec.beginMarker)
  return beginIndex !== -1 && stdout.includes(spec.endMarker, beginIndex + spec.beginMarker.length)
}

function runPosixAliasProbe(
  shellPath: string,
  aliasName: string,
  spec: PosixAliasProbeSpec,
  probeEnv: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal
): Promise<string | null> {
  if (signal.aborted) {
    return Promise.reject(abortErrorFor(signal))
  }
  return new Promise<string | null>((resolve, reject) => {
    let child: ReturnType<typeof spawnShellProbe>
    try {
      child = spawnShellProbe(shellPath, spec.args, probeEnv, true, true)
    } catch {
      resolve(null)
      return
    }
    const lifetime = bindShellProbeLifetime(child)
    const decoder = new StringDecoder('utf8')
    let stdout = ''
    let stdoutBytes = 0
    let settled = false

    const detachListeners = (): void => {
      signal.removeEventListener('abort', onAbort)
      child.stdout?.off('data', onData)
      child.off('error', onError)
      child.off('close', onClose)
    }

    const settle = (value: string | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      detachListeners()
      lifetime.release()
      resolve(value)
    }

    const onAbort = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      detachListeners()
      lifetime.kill()
      lifetime.release()
      reject(abortErrorFor(signal))
    }

    const timer = setTimeout(() => {
      if (settled) {
        lifetime.kill()
        lifetime.release()
        return
      }
      lifetime.kill()
      settle(null)
    }, timeoutMs)

    const onData = (chunk: Buffer): void => {
      if (settled) {
        return
      }
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_PROBE_STDOUT_BYTES) {
        lifetime.kill()
        settle(null)
        return
      }
      const unseen = Math.max(0, stdout.length - spec.endMarker.length)
      stdout += decoder.write(chunk)
      if (!stdout.includes(spec.endMarker, unseen) || !hasCompleteFence(stdout, spec)) {
        return
      }
      // Settle immediately once the closing fence arrives so background rc jobs cannot stall resolution.
      const captured = spec.readStdout(stdout)
      settled = true
      detachListeners()
      timer.unref()
      lifetime.unref()
      resolve(captured === null ? null : parsePosixAliasOutput(captured, aliasName))
    }

    const onError = (): void => {
      settle(null)
    }

    const onClose = (): void => {
      stdout += decoder.end()
      const captured = spec.readStdout(stdout)
      settle(captured === null ? null : parsePosixAliasOutput(captured, aliasName))
    }

    signal.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', onData)
    child.on('error', onError)
    child.on('close', onClose)
  })
}

/** Probe a POSIX interactive login shell for a single alias definition without blocking the event loop. */
export function probePosixShellAlias(
  shellPath: string,
  aliasName: string,
  options: ProbePosixAliasOptions = {}
): Promise<string | null> {
  if (options.signal?.aborted) {
    return Promise.reject(abortErrorFor(options.signal))
  }
  const spec = posixAliasProbeSpec(shellPath, aliasName)
  if (!spec) {
    return Promise.resolve(null)
  }
  const baseEnv = options.env ?? process.env
  const probeEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD:
      baseEnv.POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD ?? 'true',
    DISABLE_AUTO_UPDATE: baseEnv.DISABLE_AUTO_UPDATE ?? 'true'
  }
  const timeoutMs = options.timeoutMs ?? POSIX_ALIAS_PROBE_TIMEOUT_MS
  const key = `${shellPath}\0${aliasName}\0${probeEnv.HOME ?? ''}\0${probeEnv.ZDOTDIR ?? ''}\0${timeoutMs}`
  let entry = inFlightAliasProbes.get(key)
  if (entry && entry.controller.signal.aborted) {
    inFlightAliasProbes.delete(key)
    entry = undefined
  }
  if (!entry) {
    const controller = new AbortController()
    let created!: InFlightAliasProbe
    const promise = runPosixAliasProbe(
      shellPath,
      aliasName,
      spec,
      probeEnv,
      timeoutMs,
      controller.signal
    ).finally(() => {
      created.settled = true
      if (inFlightAliasProbes.get(key) === created) {
        inFlightAliasProbes.delete(key)
      }
    })
    created = {
      controller,
      waiters: new PromiseSettlementWaiters(promise),
      settled: false
    }
    inFlightAliasProbes.set(key, created)
    entry = created
  }
  return entry.waiters.wait({
    signal: options.signal,
    createAbortError: () => abortErrorFor(options.signal),
    onAbandon: () => {
      if (!entry.settled && entry.waiters.waiterCount === 0 && !entry.controller.signal.aborted) {
        if (inFlightAliasProbes.get(key) === entry) {
          inFlightAliasProbes.delete(key)
        }
        entry.controller.abort(abortErrorFor(options.signal))
      }
    }
  })
}

type AliasChainState = {
  initialAlias: string
  currentName: string
  depth: number
  visited: Set<string>
  prefixArgs: string[]
  envOverrides: Record<string, string> | undefined
}

type AliasChainContext = {
  lookup: (name: string) => Promise<string | null>
  options: ResolvePosixShellAliasOptions
}

async function resolveAliasChainStep(
  state: AliasChainState,
  context: AliasChainContext
): Promise<PosixShellAliasResolution> {
  if (state.depth >= MAX_ALIAS_EXPANSION_DEPTH) {
    return { status: 'cycle', alias: state.initialAlias }
  }
  const { lookup, options } = context
  options.signal?.throwIfAborted()
  const rawBody = await lookup(state.currentName)
  options.signal?.throwIfAborted()
  if (rawBody === null) {
    return state.depth === 0
      ? { status: 'notFound' }
      : { status: 'targetNotFound', alias: state.initialAlias, targetProgram: state.currentName }
  }
  const parsed = parsePosixAliasBody(rawBody, { homePath: options.env?.HOME || homedir() })
  if (!parsed.ok) {
    return { status: 'unsupportedSyntax', alias: state.initialAlias }
  }
  const nextPrefixArgs = [...parsed.args, ...state.prefixArgs]
  // POSIX alias expansion is textual left-to-right, so inner assignments override outer ones.
  const nextEnv = parsed.env ? { ...state.envOverrides, ...parsed.env } : state.envOverrides
  const resolvedCommand = await options.resolveExecutable(parsed.program, nextEnv?.PATH)
  options.signal?.throwIfAborted()
  if (resolvedCommand) {
    return {
      status: 'resolved',
      command: resolvedCommand,
      program: parsed.program,
      prefixArgs: nextPrefixArgs,
      ...(nextEnv && Object.keys(nextEnv).length > 0 ? { envOverrides: nextEnv } : {})
    }
  }
  if (!isPosixAliasNameCandidate(parsed.program)) {
    return { status: 'targetNotFound', alias: state.initialAlias, targetProgram: parsed.program }
  }
  if (state.visited.has(parsed.program)) {
    return { status: 'cycle', alias: state.initialAlias }
  }
  state.visited.add(parsed.program)
  return resolveAliasChainStep(
    {
      ...state,
      currentName: parsed.program,
      depth: state.depth + 1,
      prefixArgs: nextPrefixArgs,
      envOverrides: nextEnv
    },
    context
  )
}

/** Resolve a bare command name through POSIX shell aliases (including chained aliases) to a runnable binary. */
export async function resolvePosixShellAliasAsync(
  aliasName: string,
  options: ResolvePosixShellAliasOptions
): Promise<PosixShellAliasResolution> {
  if (!isPosixAliasNameCandidate(aliasName)) {
    return { status: 'notFound' }
  }
  const shellPath =
    options.shellPath !== undefined ? options.shellPath : resolveProfileLoadingShell()
  if (!options.lookupAlias && (!shellPath || !posixAliasProbeSpec(shellPath, aliasName))) {
    return { status: 'notFound' }
  }
  const lookup =
    options.lookupAlias ??
    ((name: string) =>
      probePosixShellAlias(shellPath!, name, {
        ...(options.env ? { env: options.env } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.signal ? { signal: options.signal } : {})
      }))
  return resolveAliasChainStep(
    {
      initialAlias: aliasName,
      currentName: aliasName,
      depth: 0,
      visited: new Set<string>([aliasName]),
      prefixArgs: [],
      envOverrides: undefined
    },
    { lookup, options }
  )
}
