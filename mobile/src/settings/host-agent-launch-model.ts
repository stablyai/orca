import * as z from 'zod'
import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent-config'
import { settingsField } from './mobile-settings-projection'

export type HostDefaultAgent = TuiAgent | 'blank' | null

/** The settings.mutateAgentLaunch changes this page sends; the host's schema has more. */
export type HostAgentLaunchMutation =
  | { type: 'default'; agent: HostDefaultAgent }
  | { type: 'arguments'; agent: TuiAgent; value: string }
  | { type: 'user-arguments'; agent: TuiAgent; value: string }
  | { type: 'environment-set'; agent: TuiAgent; name: string; value: string }
  | { type: 'environment-remove'; agent: TuiAgent; name: string }

/** The part of a host's agent launch settings the phone edits. */
export type HostAgentLaunch = {
  defaultTuiAgent: HostDefaultAgent
  disabledTuiAgents: readonly string[]
  args: Readonly<Partial<Record<TuiAgent, string>>>
  environmentNames: Readonly<Partial<Record<TuiAgent, readonly string[]>>>
  /** Hosts that store the permission apart from Arguments take `user-arguments`; older ones the whole text. */
  userArgsOnly: boolean
}

const StringRecord = z.record(z.string(), z.string())
const Reply = z.object({
  defaultTuiAgent: z.unknown().optional(),
  disabledTuiAgents: z.array(z.string()).catch([]).optional(),
  agentDefaultArgs: StringRecord.catch({}).optional(),
  environmentNames: z.record(z.string(), z.array(z.string())).catch({}).optional(),
  agentPermission: z
    .object({ userArgs: StringRecord.catch({}) })
    .optional()
    .catch(undefined)
})

function agentRecord<T>(record: Record<string, T> | undefined): Partial<Record<TuiAgent, T>> {
  const result: Partial<Record<TuiAgent, T>> = {}
  for (const [agent, value] of Object.entries(record ?? {})) {
    if (isTuiAgent(agent)) {
      result[agent] = value
    }
  }
  return result
}

function defaultAgent(value: unknown): HostDefaultAgent {
  // A newer host's default agent reads as Auto, as the new-tab menu does.
  return value === 'blank' || isTuiAgent(value) ? value : null
}

/** The settings member of a settings.getAgentLaunch / settings.mutateAgentLaunch reply, or null. */
export function hostAgentLaunchFromReply(reply: unknown): HostAgentLaunch | null {
  const parsed = Reply.safeParse(settingsField(reply, 'settings'))
  if (!parsed.success) {
    return null
  }
  const settings = parsed.data
  const userArgs = settings.agentPermission?.userArgs
  return {
    defaultTuiAgent: defaultAgent(settings.defaultTuiAgent),
    disabledTuiAgents: settings.disabledTuiAgents ?? [],
    args: agentRecord(userArgs ?? settings.agentDefaultArgs),
    environmentNames: agentRecord(settings.environmentNames),
    userArgsOnly: userArgs !== undefined
  }
}

export function argumentsMutation(
  launch: HostAgentLaunch,
  agent: TuiAgent,
  value: string
): HostAgentLaunchMutation {
  return launch.userArgsOnly
    ? { type: 'user-arguments', agent, value }
    : { type: 'arguments', agent, value }
}

// Values never come back from the host; this only decides whether the field hides what is typed.
const SECRET_NAME = /KEY|TOKEN|SECRET|PASS|AUTH|CRED|PRIVATE|COOKIE|SESSION/i

export function isSecretLookingEnvironmentName(name: string): boolean {
  return SECRET_NAME.test(name)
}
