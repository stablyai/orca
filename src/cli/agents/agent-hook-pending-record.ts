import type { RuntimeClient } from '../runtime/client'
import { isLocalEnvironmentSelector } from '../hosts/local-environment-selector'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  groupHookQuestion,
  hookQuestionHostSelector,
  type GroupedHookQuestion
} from './agent-hook-host-question'

/** The host a command talked to. No selector: it was reached by a pairing code, which cannot be printed back. */
export type HookQuestionRecordHost = { name: string; selector: string | null }

/** What a script or agent that just connected to, started or used a host is told about its open hook question. */
export type HookQuestionRecord = Pick<
  GroupedHookQuestion,
  'title' | 'body' | 'choices' | 'answerCommands'
> & {
  id: string
  host: HookQuestionRecordHost
  /** Reads the question with the agents it asks about; absent for a server that is not saved yet. */
  questionCommand?: string
  advice?: string
}

const SAVE_SERVER_ADVICE =
  'Save the server with `orca environment add`, then run: orca agent hooks question --environment <name>'

export function savedServerHookQuestionHost(name: string): HookQuestionRecordHost {
  return { name, selector: hookQuestionHostSelector(name) }
}

/** The host the command's own connection reaches, however it was selected: a flag, --host or the environment. */
export function commandHookQuestionHost(
  client: Pick<RuntimeClient, 'isRemote' | 'environmentSelector'>,
  flags: ReadonlyMap<string, string | boolean>
): HookQuestionRecordHost {
  if (!client.isRemote) {
    return { name: 'this computer', selector: hookQuestionHostSelector(null) }
  }
  const typed = flags.get('environment')
  // The name as the caller typed it reads better than the id it resolved to.
  const saved =
    typeof typed === 'string' && !isLocalEnvironmentSelector(typed)
      ? typed
      : client.environmentSelector
  return saved
    ? savedServerHookQuestionHost(saved)
    : { name: 'the server this pairing code reaches', selector: null }
}

/**
 * Built only from the status the command already fetched, so no host is ever asked anything extra.
 * Undefined for every host that is not new to Orca, and while the feature is off.
 */
export function hookQuestionRecord(
  status: Pick<RuntimeStatus, 'hookQuestion'> | undefined,
  host: HookQuestionRecordHost,
  active = AGENT_HOOK_CONSENT_ACTIVE
): HookQuestionRecord | undefined {
  const question = active ? status?.hookQuestion : undefined
  if (!question) {
    return undefined
  }
  const { title, body, choices, answerCommands } = groupHookQuestion(
    [{ name: host.name, id: question.id, agents: [] }],
    [],
    host.selector ?? ''
  )
  return {
    id: question.id,
    host,
    title,
    body,
    choices,
    ...(host.selector
      ? { answerCommands, questionCommand: `orca agent hooks question ${host.selector}` }
      : { answerCommands: {}, advice: SAVE_SERVER_ADVICE })
  }
}

/** One line for stderr, so plain output stays as it was and a script or agent still cannot miss it. */
export function formatHookQuestionNotice(record: HookQuestionRecord): string {
  return `Hooks question open on ${record.host.name}. Ask the user, then ${
    record.questionCommand ? `run: ${record.questionCommand}` : `answer it there. ${record.advice}`
  }`
}

/** Adds the record to a result for --json, and says it on stderr otherwise. */
export function withHookQuestion<TResult extends object>(
  result: TResult,
  record: HookQuestionRecord | undefined,
  json: boolean
): TResult & { hookQuestion?: HookQuestionRecord } {
  if (!record) {
    return result
  }
  if (!json) {
    console.error(formatHookQuestionNotice(record))
  }
  return { ...result, hookQuestion: record }
}
