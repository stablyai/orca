import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { codexDatedRolloutRelativePath } from '../../codex/history/resume/codex-session-resume-home'

type RecoveryHistory = 'blocked' | 'reachable' | { projects: string }

export async function canonicalPath(path: string): Promise<string | null> {
  return realpath(path).then(normalizeRuntimePathForComparison, () => null)
}

export type RecoveryHistorySubject =
  | { record: AgentSessionRecord; transcriptPath?: string }
  | {
      record?: undefined
      accountHome: AgentSessionAccountHome
      transcriptPath?: string
      model?: string
    }

export type RecoveryTranscriptReader = (
  record: AgentSessionRecord,
  env: NodeJS.ProcessEnv,
  assertCurrent: () => void
) => Promise<string | undefined>

export async function collectRecoveryHistorySubjects(
  affected: readonly {
    record?: AgentSessionRecord
    subject?: { kind: 'terminal'; resumes: boolean; transcriptPath?: string; model?: string }
    home: AgentSessionAccountHome
  }[],
  transcript: RecoveryTranscriptReader,
  launchEnv: NodeJS.ProcessEnv,
  assertCurrent: () => void
): Promise<RecoveryHistorySubject[] | null> {
  const subjects: RecoveryHistorySubject[] = []
  for (const entry of affected) {
    assertCurrent()
    if (entry.record) {
      const transcriptPath = await transcript(entry.record, launchEnv, assertCurrent)
      if (!transcriptPath) {
        return null
      }
      subjects.push({ record: entry.record, transcriptPath })
    } else if (entry.subject?.kind === 'terminal' && entry.subject.resumes) {
      subjects.push({
        accountHome: entry.home,
        transcriptPath: entry.subject.transcriptPath,
        ...(entry.subject.model ? { model: entry.subject.model } : {})
      })
    }
  }
  return subjects
}

export async function readRecoveryHistory(
  provider: OrderedAccountProvider,
  chats: readonly RecoveryHistorySubject[],
  assertCurrent?: () => void
): Promise<RecoveryHistory> {
  let projects: string | undefined
  for (const entry of chats) {
    assertCurrent?.()
    const { record, transcriptPath } = entry
    if (
      record &&
      (record.provider !== provider || record.location.wslDistro !== null || !transcriptPath)
    ) {
      return 'blocked'
    }
    if (provider === 'claude') {
      const home = agentSessionAccountHomePath(record ? record.accountHome : entry.accountHome)
      const root = home && (await canonicalPath(join(home, 'projects')))
      if (!root || (projects !== undefined && root !== projects)) {
        return 'blocked'
      }
      projects = root
    } else {
      const rollout = transcriptPath ? await realpath(transcriptPath).catch(() => null) : null
      if (!rollout || !codexDatedRolloutRelativePath(resolve(rollout, '../../../..'), rollout)) {
        return 'blocked'
      }
    }
  }
  return projects ? { projects } : 'reachable'
}

export async function hasClaudeNonSubscriptionSettingsEnv(configDir: string): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(configDir, 'settings.json'), 'utf8'))
    const env = parsed && typeof parsed === 'object' && 'env' in parsed ? parsed.env : null
    return Boolean(
      env &&
      typeof env === 'object' &&
      !Array.isArray(env) &&
      CLAUDE_NON_SUBSCRIPTION_ENV.some((key) => {
        const value: unknown = Object.hasOwn(env, key)
          ? Object.getOwnPropertyDescriptor(env, key)?.value
          : null
        return typeof value === 'string' ? value.trim().length > 0 : value != null
      })
    )
  } catch {
    return false
  }
}
