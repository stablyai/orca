import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import {
  agentSessionAccountHomePath,
  requireLegacyAgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeLastLaunchedHome } from '../../../claude/structured/launch/claude-structured-launch-home'
import { structuredAgentRuntimeMetadata } from '../../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { agentSessionPinnedLaunchDirectory } from '../../../runtime/agent-session/records/agent-session-record-launch-directory'
import { resolveSessionFilePath } from '../../session-file-resolver'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'

/** Read a transcript file's size asynchronously; never throws on missing, non-file, or aborted paths. */
export async function readTranscriptFileByteSize(
  filePath: string,
  signal?: AbortSignal
): Promise<number | null> {
  if (signal?.aborted) {
    return null
  }
  try {
    const info = await stat(filePath)
    if (signal?.aborted || !info.isFile()) {
      return null
    }
    return info.size
  } catch {
    return null
  }
}

async function resolveClaudeSourceTranscriptPath(
  record: AgentSessionRecord,
  providerSessionId: string,
  cwd: string | undefined,
  signal?: AbortSignal
): Promise<string | null> {
  const router = getClaudeProfileRouter()
  const recordHome = agentSessionAccountHomePath(record.accountHome)
  const lastLaunchedHome = claudeLastLaunchedHome(record)
  const homes = new Set([
    ...(lastLaunchedHome ? [lastLaunchedHome] : []),
    ...(recordHome ? [recordHome] : []),
    ...(router ? [...router.accountHomes(), router.systemDefaultHome()] : [])
  ])
  for (const home of homes) {
    if (signal?.aborted) {
      return null
    }
    const found = await resolveSessionFilePath(
      'claude',
      providerSessionId,
      { claudeProjectsDir: join(home, 'projects'), ...(cwd ? { cwd } : {}) },
      signal
    ).catch(() => null)
    if (found) {
      return found
    }
  }
  return null
}

async function resolveCodexSourceTranscriptPath(
  record: AgentSessionRecord,
  providerSessionId: string,
  signal?: AbortSignal
): Promise<string | null> {
  const homes = new Set<string>()
  const launched = record.launchedAccount?.accountHome
  if (launched) {
    const path = agentSessionAccountHomePath(launched)
    if (path) {
      homes.add(path)
    }
  }
  try {
    homes.add(requireLegacyAgentSessionAccountHome(record.accountHome).path)
  } catch {
    // Non-legacy account homes have no local Codex session directory to stat.
  }
  for (const home of homes) {
    if (signal?.aborted) {
      return null
    }
    const found = await resolveSessionFilePath(
      'codex',
      providerSessionId,
      { codexSessionsDirs: [join(home, 'sessions'), join(home, 'archived_sessions')] },
      signal
    ).catch(() => null)
    if (found) {
      return found
    }
  }
  return null
}

/** Resolve the on-disk transcript byte size for a chat before branching; null when unavailable. */
export async function resolveStructuredForkSourceByteSize(
  host: StructuredAgentSessionHost,
  sessionId: string,
  signal?: AbortSignal
): Promise<number | null> {
  if (signal?.aborted) {
    return null
  }
  const record = host.deps.store.getRecord(sessionId)
  if (!record) {
    return null
  }
  const { head, pendingClear } = activeProviderContext(record)
  if (!head || pendingClear) {
    return null
  }
  const metadata = structuredAgentRuntimeMetadata(record.provider)
  const providerSessionId = metadata?.sessionHistory.rowSessionId(head)
  if (!providerSessionId) {
    return null
  }
  const cwd =
    agentSessionPinnedLaunchDirectory(record) ??
    (await host.deps.resolveWorkspacePath?.(record.location.workspaceId).catch(() => undefined))
  if (signal?.aborted) {
    return null
  }
  let filePath: string | null = null
  if (record.provider === 'claude') {
    filePath = await resolveClaudeSourceTranscriptPath(record, providerSessionId, cwd, signal)
  } else if (record.provider === 'codex') {
    filePath = await resolveCodexSourceTranscriptPath(record, providerSessionId, signal)
  } else {
    filePath = await resolveSessionFilePath(
      record.provider,
      providerSessionId,
      cwd ? { cwd } : {},
      signal
    ).catch(() => null)
  }
  return filePath ? readTranscriptFileByteSize(filePath, signal) : null
}
