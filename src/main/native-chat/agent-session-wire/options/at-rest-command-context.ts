import type { StructuredAgentSessionAtRestCommands } from './structured-agent-session-at-rest-commands'

const listeners = new Set<(workspaceId?: string) => void>()
let revision = 0
let readiness: Promise<void> | undefined
const launchSettings = new Set([
  'claudeManagedAccounts',
  'activeClaudeManagedAccountId',
  'activeClaudeManagedAccountIdsByRuntime',
  'codexManagedAccounts',
  'activeCodexManagedAccountId',
  'activeCodexManagedAccountIdsByRuntime',
  'antigravityChatAuth',
  'floatingTerminalCwd',
  'agentCmdOverrides',
  'agentDefaultArgs',
  'agentDefaultEnv',
  'agentPermissionDefault',
  'agentPermissionOverrides',
  'nativeChatInheritShellEnvironment',
  'nativeChatInlineVisuals',
  'nativeChatVisualDisplayMode',
  'nativeChatShellEnvironmentVariables',
  'terminalWindowsShell',
  'terminalWindowsPowerShellImplementation',
  'httpProxyUrl',
  'httpProxyBypassRules'
])

export function retireAtRestCommandSettings(keys: Iterable<string>): void {
  if ([...keys].some((key) => launchSettings.has(key))) {
    retireAtRestCommandContext()
  }
}

export function retireAtRestCommandContext(workspaceId?: string): void {
  revision += 1
  listeners.forEach((listener) => listener(workspaceId))
}

export function bindAtRestCommandContexts(
  sources: readonly (StructuredAgentSessionAtRestCommands | undefined)[]
): () => void {
  const retire = (workspaceId?: string): void =>
    sources.forEach((source) => source?.retireContext?.(workspaceId))
  listeners.add(retire)
  return () => {
    listeners.delete(retire)
    sources.forEach((source) => source?.dispose?.())
  }
}

export const atRestCommandContextReady = (): Promise<void> | undefined => readiness

export async function refreshAtRestCommandContext<T>(operation: () => Promise<T>): Promise<T> {
  const previous = readiness
  const completion = Promise.withResolvers<void>()
  readiness = completion.promise
  retireAtRestCommandContext()
  try {
    await previous
    return await operation()
  } finally {
    if (readiness === completion.promise) {
      readiness = undefined
    }
    completion.resolve()
  }
}

export const atRestCommandContextRevision = (): number => revision

export function onAtRestCommandContextRetired(
  listener: (workspaceId?: string) => void
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
