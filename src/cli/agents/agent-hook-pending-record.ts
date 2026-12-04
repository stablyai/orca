import type { RuntimeClient } from '../runtime/client'
import { isLocalEnvironmentSelector } from '../hosts/local-environment-selector'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  groupHookQuestion,
  hookQuestionHostSelector,
  installedAmong,
  type GroupedHookQuestion,
  type HookQuestionHost
} from './agent-hook-host-question'

/** What a script or agent that just connected to, started or used a host is told about its open hook question. */
export type HookQuestionRecord = Pick<
  GroupedHookQuestion,
  'title' | 'body' | 'choices' | 'answerCommands'
> & {
  id: string
  host: { name: string; selector: string }
  agents: string[]
}

/** The host a command talked to: this computer, or the saved server it named with --environment. */
export function commandHookQuestionHost(
  client: Pick<RuntimeClient, 'call'>,
  flags: ReadonlyMap<string, string | boolean>
): HookQuestionHost {
  const typed = flags.get('environment')
  const named = typeof typed === 'string' && !isLocalEnvironmentSelector(typed) ? typed : null
  return {
    name: named ?? 'this computer',
    selector: hookQuestionHostSelector(named),
    client
  }
}

/**
 * Built from the status the command already fetched, so no host is asked anything extra unless its
 * question is open. Undefined for every host that is not new to Orca, and while the feature is off.
 */
export async function hookQuestionRecord(
  status: Pick<RuntimeStatus, 'hookQuestion'> | undefined,
  host: HookQuestionHost,
  active = AGENT_HOOK_CONSENT_ACTIVE
): Promise<HookQuestionRecord | undefined> {
  const question = active ? status?.hookQuestion : undefined
  if (!question) {
    return undefined
  }
  const agents = await installedAmong(host, question.agents)
  const { title, body, choices, answerCommands } = groupHookQuestion(
    [{ name: host.name, id: question.id, agents }],
    [],
    host.selector
  )
  return {
    id: question.id,
    host: { name: host.name, selector: host.selector },
    agents,
    title,
    body,
    choices,
    answerCommands
  }
}

/** For a server that was just saved: its connection is opened only if its status says a question is open. */
export async function savedServerHookQuestion(
  status: Pick<RuntimeStatus, 'hookQuestion'> | undefined,
  name: string,
  userDataPath: string
): Promise<HookQuestionRecord | undefined> {
  if (!AGENT_HOOK_CONSENT_ACTIVE || !status?.hookQuestion) {
    return undefined
  }
  const { RuntimeClient: SavedServerClient } = await import('../runtime/client.js')
  return hookQuestionRecord(status, {
    name,
    selector: hookQuestionHostSelector(name),
    client: new SavedServerClient(userDataPath, 60_000, null, name)
  })
}

/** One line for stderr, so plain output stays as it was and a script or agent still cannot miss it. */
export function formatHookQuestionNotice(record: HookQuestionRecord): string {
  return `Hooks question open on ${record.host.name} (${record.agents.join(', ')}). Ask the user, then run: orca agent hooks question ${record.host.selector}`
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
