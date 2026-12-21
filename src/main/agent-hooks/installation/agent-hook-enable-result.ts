import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { readAgentHookFailures, reconcileHookRow } from './agent-hook-outcomes'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { getManagedAgentHookStatuses } from './managed-agent-hook-controls'

type HookStore = Parameters<typeof saveAgentHookEdit>[0]

const field = (args: unknown, key: string): unknown =>
  args !== null && typeof args === 'object' ? Reflect.get(args, key) : undefined

const target = (name: unknown) =>
  typeof name === 'string' ? normalizeAgentHookWriteTarget(name) : null

export async function readAgentHookRows(store: HookStore, args: unknown) {
  const settings = store.getSettings()
  const names = readAgentHookAdmission(settings) && Array.isArray(args) ? args : []
  const agents = [...new Set(names.flatMap((name) => target(name) ?? []))]
  const failures = readAgentHookFailures(settings)
  const live = agents.length ? await getManagedAgentHookStatuses(agents) : []
  const current = store.getSettings()
  return agents.map((agent) => {
    const status = live.find((entry) => entry.agent === agent)
    const saved = failures.find((failure) => failure.status.agent === agent)
    return status
      ? reconcileHookRow(status, isAgentStatusHooksEnabledForAgent(current, agent), saved)
      : { agent, present: null, failure: saved }
  })
}

/** A Settings list row: turns one agent's CLI hooks on or off, merged with the saved selection. */
export async function setAgentHookRow(store: HookStore, args: unknown): Promise<void> {
  const agent = target(field(args, 'agent'))
  const enabled = field(args, 'enabled')
  if (!agent || typeof enabled !== 'boolean' || !readAgentHookAdmission(store.getSettings())) {
    throw new Error('Invalid agent hook row')
  }
  const retry = field(args, 'retry') === true
  const edit = await saveAgentHookEdit(store, {}, { agent, enabled, retry })
  await edit.hookResult
}
