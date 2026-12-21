import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { readAgentHookFailures } from './agent-hook-outcomes'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { getManagedAgentHookStatuses } from './managed-agent-hook-controls'

type HookStore = Parameters<typeof saveAgentHookEdit>[0]

const field = (args: unknown, key: string): unknown =>
  args !== null && typeof args === 'object' ? Reflect.get(args, key) : undefined

/** Each listed row's hooks on disk (null for agents whose plugin loads at launch) and its latest failed write. */
export async function readAgentHookRows(store: HookStore, args: unknown) {
  const settings = store.getSettings()
  const names = readAgentHookAdmission(settings) && Array.isArray(args) ? args : []
  const agents = names.flatMap((name) =>
    typeof name === 'string' ? (normalizeAgentHookWriteTarget(name) ?? []) : []
  )
  const live = agents.length ? await getManagedAgentHookStatuses(agents) : []
  // Hooks found on disk outdate an older failed install, whichever path repaired them.
  const present = live.flatMap((status) => (status.managedHooksPresent ? [status.agent] : []))
  const failures = readAgentHookFailures(store.getSettings(), present)
  return agents.map((agent) => ({
    agent,
    present: live.find((status) => status.agent === agent)?.managedHooksPresent ?? null,
    failure: failures.find(({ status }) => status.agent === agent)
  }))
}

/** A Settings list row: turns one agent's CLI hooks on or off, merged with the saved selection. */
export async function setAgentHookRow(store: HookStore, args: unknown): Promise<void> {
  const name = field(args, 'agent')
  const agent = typeof name === 'string' ? normalizeAgentHookWriteTarget(name) : null
  const enabled = field(args, 'enabled')
  if (!agent || typeof enabled !== 'boolean' || !readAgentHookAdmission(store.getSettings())) {
    throw new Error('Invalid agent hook row')
  }
  const retry = field(args, 'retry') === true
  await (
    await saveAgentHookEdit(store, {}, { agent, enabled, retry })
  ).hookResult
}
