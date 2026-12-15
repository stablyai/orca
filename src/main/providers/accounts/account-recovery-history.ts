import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import { SWITCH_LOCAL_OP_TIMEOUT_MS } from './automatic-switch-onward'
import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { isCodexHistorySharedAcrossAccounts } from '../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { codexDatedRolloutRelativePath } from '../../codex/history/resume/codex-session-resume-home'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AutomaticAccountSwitchCut } from './automatic-switch-adapter'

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
  affected: readonly AutomaticAccountSwitchCut[],
  transcript: RecoveryTranscriptReader,
  launchEnv: NodeJS.ProcessEnv,
  assertCurrent: () => void,
  codexSettings?: Pick<GlobalSettings, 'codexShareHistoryAcrossAccounts'>
): Promise<RecoveryHistorySubject[] | null> {
  if (
    codexSettings &&
    affected.some((entry) => entry.subject?.kind === 'terminal') &&
    !isCodexHistorySharedAcrossAccounts(codexSettings)
  ) {
    return null
  }
  const subjects: RecoveryHistorySubject[] = []
  for (const { record, subject, home } of affected) {
    assertCurrent()
    if (record) {
      const transcriptPath = await transcript(record, launchEnv, assertCurrent)
      if (!transcriptPath) {
        return null
      }
      subjects.push({ record, transcriptPath })
    } else if (subject?.kind === 'terminal' && subject.resumes) {
      subjects.push({
        accountHome: home,
        transcriptPath: subject.transcriptPath,
        ...(subject.model && { model: subject.model })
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
    const parsed: unknown = parseJsonWithoutByteOrderMark(
      await readFile(join(configDir, 'settings.json'), 'utf8')
    )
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

export async function canFollowManagedAccount(
  provider: OrderedAccountProvider,
  cut: AutomaticAccountSwitchCut,
  current: () => boolean,
  transcript: RecoveryTranscriptReader,
  env: NodeJS.ProcessEnv,
  targetHome: () => Promise<AgentSessionAccountHome | null>,
  timeoutMs = SWITCH_LOCAL_OP_TIMEOUT_MS
): Promise<boolean> {
  let expired = false
  const assertCurrent = () => {
    if (expired || !current()) {
      throw new Error('Account follow superseded')
    }
  }
  const check = async () => {
    const subjects = await collectRecoveryHistorySubjects([cut], transcript, env, assertCurrent)
    if (!subjects || !cut.record) {
      return false
    }
    const history = await readRecoveryHistory(provider, subjects, assertCurrent)
    if (history === 'blocked') {
      return false
    }
    assertCurrent()
    const home = await targetHome()
    const path = home && agentSessionAccountHomePath(home)
    return (
      !!path &&
      (history === 'reachable' ||
        history.projects === (await canonicalPath(join(path, 'projects'))))
    )
  }
  const result = await withTimeoutResult(
    check().catch(() => false),
    timeoutMs
  )
  expired = true
  return result.ok && result.value && current()
}
