import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'

type LocalPreflightContextKeyInput =
  | {
      wslDistro?: string | null
      wslDefault?: boolean
      runtimeContextKey?: string
      projectRuntime?: ProjectExecutionRuntimeResolution
    }
  | undefined

export const LOCAL_NATIVE_HOST_SCOPE_KEY = 'host'

export function localPreflightContextKey(context: LocalPreflightContextKeyInput): string {
  if (context?.projectRuntime) {
    return context.projectRuntime.status === 'resolved'
      ? context.projectRuntime.runtime.cacheKey
      : context.projectRuntime.repair.cacheKey
  }
  if (context?.runtimeContextKey) {
    return context.runtimeContextKey
  }
  if (context?.wslDistro) {
    return `wsl:${context.wslDistro}`
  }
  return context?.wslDefault ? 'wsl:default' : LOCAL_NATIVE_HOST_SCOPE_KEY
}

const ALL_AGENTS_SUFFIX = '\u0000all-agents'

/** The complete inventory: unfiltered by the disabled list, so a toggle cannot invalidate it. */
export function isCompleteAgentInventoryKey(contextKey: string): boolean {
  return contextKey.endsWith(ALL_AGENTS_SUFFIX)
}

/** Native agent detection uses process PATH, independent of the project's directory. */
export function localAgentInventoryContextKey(
  context: LocalPreflightContextKeyInput,
  includeDisabled = false
): string {
  const key =
    context?.projectRuntime?.status === 'resolved' && context.projectRuntime.runtime.kind !== 'wsl'
      ? LOCAL_NATIVE_HOST_SCOPE_KEY
      : localPreflightContextKey(context)
  return includeDisabled ? `${key}${ALL_AGENTS_SUFFIX}` : key
}

/** Physical host/distro scope for background freshness & coalescing across projects sharing one WSL distro. */
export function localAgentInventoryHostScopeKey(
  context: LocalPreflightContextKeyInput,
  includeDisabled = false
): string {
  const key =
    context?.projectRuntime?.status === 'resolved'
      ? context.projectRuntime.runtime.kind === 'wsl'
        ? `wsl:${context.projectRuntime.runtime.distro}`
        : LOCAL_NATIVE_HOST_SCOPE_KEY
      : localPreflightContextKey(context)
  return includeDisabled ? `${key}${ALL_AGENTS_SUFFIX}` : key
}
