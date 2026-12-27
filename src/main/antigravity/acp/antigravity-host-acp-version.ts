import { createHash } from 'node:crypto'

export type AntigravityHostAcpInvocation = {
  command?: string
  prefixArgs?: readonly string[]
  defaultEnv?: Readonly<Record<string, string>>
  settings?: { agentDefaultEnv?: { antigravity?: Readonly<Record<string, string>> } }
}

export type AntigravityHostAcpVersionCheck = {
  version?: string
}

const MAX_LATEST_CHECKS = 32
const latestChecks = new Map<string, AntigravityHostAcpVersionCheck>()
let activeInvocationKey: string | null = null

export function hashAntigravityDefaultEnv(env?: Readonly<Record<string, string>>): string {
  const entries = Object.entries(env ?? {}).sort(([a], [b]) => a.localeCompare(b))
  if (entries.length === 0) {
    return ''
  }
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex')
}

export function antigravityLaunchSettingsSignature(settings?: {
  agentCmdOverrides?: { antigravity?: string }
  agentDefaultEnv?: { antigravity?: Readonly<Record<string, string>> }
}): string {
  return JSON.stringify([
    settings?.agentCmdOverrides?.antigravity?.trim() ?? '',
    hashAntigravityDefaultEnv(settings?.agentDefaultEnv?.antigravity)
  ])
}

export function antigravityHostAcpInvocationKey(
  command: string,
  prefixArgs: readonly string[] = [],
  defaultEnv?: Readonly<Record<string, string>>
): string {
  const base = prefixArgs.length > 0 ? `${command}\u0000${JSON.stringify(prefixArgs)}` : command
  const envHash = hashAntigravityDefaultEnv(defaultEnv)
  return envHash ? `${base}\u0000${envHash}` : base
}

const keyForInvocation = (invocation?: AntigravityHostAcpInvocation): string | null =>
  invocation?.command
    ? antigravityHostAcpInvocationKey(
        invocation.command,
        invocation.prefixArgs,
        invocation.defaultEnv ?? invocation.settings?.agentDefaultEnv?.antigravity
      )
    : null

export function setLatestAntigravityHostAcpCheck(
  invocationKey: string,
  check: AntigravityHostAcpVersionCheck
): void {
  latestChecks.delete(invocationKey)
  if (latestChecks.size >= MAX_LATEST_CHECKS) {
    const oldest = latestChecks.keys().next().value
    if (oldest !== undefined) {
      latestChecks.delete(oldest)
    }
  }
  latestChecks.set(invocationKey, check)
  if (activeInvocationKey === null) {
    activeInvocationKey = invocationKey
  }
}

export function clearAntigravityHostAcpVersions(): void {
  latestChecks.clear()
}

export function setActiveAntigravityHostAcpInvocation(
  invocation?: AntigravityHostAcpInvocation
): void {
  activeInvocationKey = keyForInvocation(invocation)
}

/** The version of the agy the latest answer vouched for, for naming what chats run on; null when it
 *  did not pass. Reads the cache only, so it never starts agy. */
export function readyAntigravityHostAcpVersion(
  invocation?: AntigravityHostAcpInvocation
): string | null {
  const key = keyForInvocation(invocation) ?? activeInvocationKey
  return key ? (latestChecks.get(key)?.version ?? null) : null
}
