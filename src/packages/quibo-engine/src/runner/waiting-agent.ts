import type { AnswerState, RunnerHost, RunOutcome } from '../contracts'
import { permissionPrompt, waitingRun, type Said } from './orca/agent-question'
import type { createSessionRecords, SessionRecord } from './orca/session-records'
import { keepResult, runUsageOf } from './session-usage'

type Host = {
  records: ReturnType<typeof createSessionRecords>
  options: { permissionGraceMs: number; agent: string }
}

type Waits = Pick<SessionRecord, 'permissionWait' | 'waiting'>

/** Kept on disk, so an engine restart neither loses a wait nor starts it over. */
async function keep({ records }: Host, record: SessionRecord, waits: Waits): Promise<void> {
  Object.assign(record, waits)
  const latest = await records.read(record.id)
  if (latest) {
    await records.write({ ...latest, ...waits })
  }
}

/** Whether a blocked agent's permission prompt may still clear without a person. */
async function mayStillClear(host: Host, record: SessionRecord, agent: Said): Promise<boolean> {
  const prompt = permissionPrompt(agent)
  if (!prompt) {
    return false
  }
  if (record.permissionWait?.prompt !== prompt) {
    await keep(host, record, { permissionWait: { prompt, since: Date.now() } })
  }
  return Date.now() - record.permissionWait!.since < host.options.permissionGraceMs
}

const questionOf = (agent: Said): string | null => waitingRun(agent).question ?? null

/** Whether a waiting agent has moved on to another question or prompt. */
export const asksSomethingElse = (record: SessionRecord, agent: Said): boolean =>
  record.waiting !== undefined && record.waiting.question !== questionOf(agent)

/** What a blocked agent needs from its owner, or null while its prompt may still clear by itself. */
export async function askOwner(
  host: Host,
  record: SessionRecord,
  agent: Said
): Promise<RunOutcome | null> {
  if (await mayStillClear(host, record, agent)) {
    return null
  }
  if (!record.waiting || asksSomethingElse(record, agent)) {
    await keep(host, record, { waiting: { question: questionOf(agent), since: Date.now() } })
  }
  return { ...waitingRun(agent), askedAt: record.waiting!.since }
}

/** The agent works again, so the same prompt or question later on is a new one. */
export async function endWaits(host: Host, record: SessionRecord): Promise<void> {
  if (record.permissionWait || record.waiting) {
    await keep(host, record, { permissionWait: undefined, waiting: undefined })
  }
}

/** The calls of a runner that go by its session records alone. */
export function recordCalls(
  setup: () => Host,
  runner: string,
  answerOf: (record: SessionRecord) => Promise<AnswerState>
): Required<Pick<RunnerHost, 'answer' | 'endWait' | 'usage'>> {
  return {
    async answer(session) {
      const record = await setup().records.read(session.id)
      return !record || record.result ? 'gone' : answerOf(record)
    },
    async endWait(session) {
      const { records, options } = setup()
      const record = await records.read(session.id)
      const unanswered: RunOutcome = {
        kind: 'blocked',
        cost: 0,
        reason: 'needs input',
        question: record?.waiting?.question ?? undefined
      }
      return record && keepResult(records, record, unanswered, runner, options.agent)
    },
    usage: async (session) =>
      runUsageOf(await setup().records.read(session.id), runner, setup().options.agent)
  }
}
