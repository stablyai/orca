import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { getAgentModelProbeSpec } from '../../../shared/agent-session/options/model-catalog/agent-model-probe-spec'
import {
  OMP_ENABLED_MODELS_ARGS,
  OMP_MODEL_LIST_ARGS,
  parseOmpEnabledModels
} from '../../../shared/agent-session/options/model-catalog/omp-model-list-probe'
import type { CommandTemplateBackslash } from '../../../shared/source-control/ai/generation/commit-message-prompt'
import { resolveGenerationBinary } from '../execution/managed-generation-binary'
import { runSourceControlPolicyProbe } from '../policies/source-control-policy-probe'
import type {
  DiscoverCommitMessageModelsResult,
  SpawnSourceControlAgent
} from '../source-control-text-generation-types'
import { planModelDiscovery } from './commit-message-model-discovery-policy'
import { filterOmpModelsByEnabledModels } from './omp-enabled-models-filter'

// Paired clients stop waiting 15 s after the listing's own limit.
const ENABLED_MODELS_TIMEOUT_MS = 5_000

const NATIVE_HOST_PROJECT_MARKERS = [
  '.git',
  '.omp/config.yml',
  '.omp/config.yaml',
  '.omp/settings.json',
  '.claude/settings.json',
  '.cursor/settings.json',
  '.gemini/settings.json',
  'opencode.json',
  '.codex/config.toml'
] as const

type OmpScope = {
  cwd?: string
  wslDistro?: string
  useCwdForNative?: boolean
  env: NodeJS.ProcessEnv | undefined
  agentCommandOverride?: string
  backslash: CommandTemplateBackslash
  spawnAgent: SpawnSourceControlAgent
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

async function markerIsAbsent(path: string): Promise<boolean> {
  try {
    await stat(path)
    return false
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}

/** True only when the native host cwd has no project markers outside the user's home directory. */
async function isTrustedNativeOmpHostCwd(
  cwd?: string,
  homeDir?: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) {
    return false
  }
  let current: string
  let home: string | null = null
  try {
    const raw = cwd ?? process.cwd()
    if (!raw.trim()) {
      return false
    }
    current = resolve(raw)
    const rawHome = homeDir === undefined ? homedir() : homeDir
    home = rawHome ? resolve(rawHome) : null
  } catch {
    return false
  }
  for (; ; current = dirname(current)) {
    if (signal?.aborted) {
      return false
    }
    if (!home || !samePath(current, home)) {
      const checks = Promise.all(
        NATIVE_HOST_PROJECT_MARKERS.map((marker) => markerIsAbsent(join(current, marker)))
      )
      let absent: boolean[]
      try {
        absent = await waitForPromiseWithSignal(checks, signal)
      } catch {
        return false
      }
      if (absent.some((isAbsent) => !isAbsent)) {
        return false
      }
    }
    if (dirname(current) === current) {
      return true
    }
  }
}

/** Project config and path scopes change OMP's answer, so it is read in scope, never cached. */
async function readOmpEnabledModels(scope: OmpScope): Promise<string[]> {
  const spec = getAgentModelProbeSpec('omp')
  const planned = spec && planModelDiscovery(spec, scope.agentCommandOverride, scope.backslash)
  if (!planned?.ok) {
    return []
  }
  const { plan } = planned
  const useCwdForNative = scope.useCwdForNative ?? true
  const workspaceCwd = useCwdForNative ? scope.cwd : undefined
  if (useCwdForNative && !workspaceCwd?.trim()) {
    return []
  }
  const signal = AbortSignal.timeout(ENABLED_MODELS_TIMEOUT_MS)
  try {
    if (!useCwdForNative) {
      const trusted = await waitForPromiseWithSignal(
        isTrustedNativeOmpHostCwd(undefined, undefined, signal),
        signal
      )
      if (!trusted || signal.aborted) {
        return []
      }
    }
    const { env, wslDistro, spawnAgent } = scope
    const target = {
      kind: 'local' as const,
      cwd: workspaceCwd ?? '',
      env,
      wslDistro
    }
    const binary = await waitForPromiseWithSignal(
      resolveGenerationBinary({
        agentId: 'omp',
        agentCommandOverride: scope.agentCommandOverride,
        plan,
        target,
        useCwdForNative,
        signal
      }),
      signal
    )
    if (binary === null || signal.aborted) {
      return []
    }
    const { stdout } = await runSourceControlPolicyProbe({
      plan: { ...plan, binary },
      args: [...plan.args.slice(0, -OMP_MODEL_LIST_ARGS.length), ...OMP_ENABLED_MODELS_ARGS],
      target,
      useCwdForNative,
      signal,
      spawnAgent
    }).result
    return parseOmpEnabledModels(stdout) ?? []
  } catch {
    return []
  }
}

/** Marks what the asking scope's enabledModels leaves out; OMP still runs those, so none is dropped. */
export async function hideModelsOutsideOmpScope(
  listing: Promise<DiscoverCommitMessageModelsResult>,
  scope: OmpScope
): Promise<DiscoverCommitMessageModelsResult> {
  const [listed, patterns] = await Promise.all([listing, readOmpEnabledModels(scope)])
  if (!listed.success || listed.catalogOrigin !== 'probe') {
    return listed
  }
  const enabled = new Set(filterOmpModelsByEnabledModels(listed.models, patterns))
  return {
    ...listed,
    models: listed.models.map((model) => (enabled.has(model) ? model : { ...model, hidden: true }))
  }
}
