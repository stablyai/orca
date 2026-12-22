import {
  isAsking,
  type ModelUsage,
  type RunOutcome,
  type RunUsage,
  type SessionUsage
} from '../contracts'
import { readClaudeUsage, unknownUsage } from './claude/claude-usage'
import type { createSessionRecords, SessionRecord } from './orca/session-records'

const ID = /^[\w.:-]{1,200}$/

/** The part of the cost that is known; `models` says what is missing. */
export const knownCost = (models: ModelUsage[]): number =>
  models.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0)

/** Never throws: a failed read is recorded as unknown. */
async function usageOf(
  record: SessionRecord,
  runner: string,
  launchedAgent: string
): Promise<SessionUsage> {
  const session = record.agentSession
  const agent = session?.agent ?? launchedAgent
  const usage: SessionUsage = {
    runner,
    agent,
    agentSessionId: session && ID.test(session.value) ? session.value : null,
    startedAt: record.startedAt ? new Date(record.startedAt).toISOString() : null,
    endedAt: null,
    models: []
  }
  if (agent !== 'claude' || !session) {
    return { ...usage, models: [unknownUsage(agent === 'claude' ? 'no-session' : 'other-agent')] }
  }
  try {
    const read = await readClaudeUsage(session.value, record.workspacePath, session.transcriptPath)
    return { ...usage, ...read, startedAt: read.startedAt ?? usage.startedAt }
  } catch {
    return { ...usage, models: [unknownUsage('unreadable')] }
  }
}

/** Null for a record from an engine that did not say which run it belongs to. */
export async function runUsageOf(
  record: SessionRecord | null,
  runner: string,
  launchedAgent: string
): Promise<RunUsage | null> {
  if (!record?.run) {
    return null
  }
  const usage = record.result?.usage ?? (await usageOf(record, runner, launchedAgent))
  return { ...usage, ...record.run }
}

type Records = ReturnType<typeof createSessionRecords>

/** The one place a run's result is stored, so every way it can end is counted, and once. */
export async function keepResult(
  records: Records,
  record: SessionRecord,
  outcome: RunOutcome,
  runner: string,
  launchedAgent: string
): Promise<RunOutcome> {
  if (isAsking(outcome)) {
    return outcome
  }
  const latest = (await records.read(record.id)) ?? record
  if (latest.result) {
    return latest.result
  }
  const usage = await usageOf(latest, runner, launchedAgent)
  const result = { ...outcome, cost: knownCost(usage.models), usage }
  // A stop and a settle may both have read the transcript; the first to finish stands.
  const now = (await records.read(record.id)) ?? latest
  if (now.result) {
    return now.result
  }
  await records.write({ ...now, result })
  return result
}
