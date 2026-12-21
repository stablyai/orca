import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { readAgentHookFailures, reconcileAgentHookFailure } from './agent-hook-outcomes'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { getManagedAgentHookStatuses } from './managed-agent-hook-controls'

type HookStore = Parameters<typeof saveAgentHookEdit>[0]

const field = (args: unknown, key: string): unknown =>
  args !== null && typeof args === 'object' ? Reflect.get(args, key) : undefined

/** Each listed row's hooks on disk (null for agents whose plugin loads at launch) and its latest failed write. */
export async function readAgentHookRows(store: HookStore, args: unknown) {
  const settings = store.getSettings()
  const names = readAgentHookAdmission(settings) && Array.isArray(args) ? args : []
  const agents = [
    ...new Set(
      names.flatMap((name) =>
        typeof name === 'string' ? (normalizeAgentHookWriteTarget(name) ?? []) : []
      )
    )
  ]
  const failures = readAgentHookFailures(settings)
  const live = agents.length ? await getManagedAgentHookStatuses(agents) : []
  const current = store.getSettings()
  return agents.map((agent) => {
    const status = live.find((entry) => entry.agent === agent)
    const saved = failures.find((failure) => failure.status.agent === agent)
    const selected = isAgentStatusHooksEnabledForAgent(current, agent)
    const failure = status ? reconcileAgentHookFailure(status, selected, saved) : saved
    // Hooks still on disk for a turned-off agent read as a failed removal, even after a restart.
    const leftover =
      status?.managedHooksPresent && !selected ? { status, removing: true } : undefined
    return {
      agent,
      present: status?.managedHooksPresent ?? null,
      failure: failure ?? leftover
    }
  })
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
