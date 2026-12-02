import { AsyncLocalStorage } from 'node:async_hooks'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './windows-native-hook-executable'

const NATIVE_EXE_SUFFIX = new RegExp(
  `(?:^|/)agent-hooks/${escapeRegExp(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)}$`
)

const strictHookOwnership = new AsyncLocalStorage<boolean>()

export function withOrcaHookPathOwnership<T>(remove: () => T): T {
  return strictHookOwnership.run(true, remove)
}

function hasOrcaScriptRoot(normalized: string): boolean {
  if (!strictHookOwnership.getStore()) {
    return true
  }
  if (normalized.startsWith('${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/')) {
    return true
  }
  if (/(?:^|\/)\.orca\/agent-hooks\/[^/]+$/.test(normalized)) {
    return true
  }
  const resources = process.resourcesPath?.replaceAll('\\', '/')
  return Boolean(resources && normalized.startsWith(`${resources}/agent-hooks/`))
}

export function isOwnedNativeHookExecutable(path: string): boolean {
  const normalized = path.replaceAll('\\', '/')
  return NATIVE_EXE_SUFFIX.test(normalized) && hasOrcaScriptRoot(normalized)
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function isManagedScriptPathValue(
  pathValue: string,
  scriptNames: ReadonlySet<string>
): boolean {
  const normalized = pathValue.replaceAll('\\', '/')
  const match = normalized.match(/(?:^|\/)agent-hooks\/([^/]+)$/)
  return match !== null && scriptNames.has(match[1]) && hasOrcaScriptRoot(normalized)
}
