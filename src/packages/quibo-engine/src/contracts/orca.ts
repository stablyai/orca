import type {
  OrcaAccountUsageSnapshot,
  OrgQuotaEvaluation,
  OrgQuotaPolicy
} from '../orca-adapter/usage-quota'
import type { RuntimeActivationMode } from '../orca-adapter/runtime-profiles'
import type { Actor } from './records'

export type OrcaBridgeStatus = {
  readonly enabled: boolean
  readonly orgId: string | null
  readonly profileId: string | null
  readonly endpoint: string | null
  readonly mode: RuntimeActivationMode | null
  readonly readOnly: boolean
  readonly cloudDisabled: boolean
}

export type OrcaQuotaReport = {
  readonly orgId: string
  readonly profileId: string
  readonly evaluation: OrgQuotaEvaluation
  readonly accounts: readonly OrcaAccountUsageSnapshot[]
  readonly policy: OrgQuotaPolicy
}

export type OrcaBridgeService = {
  status: (actor: Actor) => Promise<OrcaBridgeStatus>
  listBots: (actor: Actor) => Promise<unknown[]>
  createBot: (
    actor: Actor,
    input: { id?: string; name: string; soul?: string; [key: string]: unknown }
  ) => Promise<unknown>
  deleteBot: (actor: Actor, botId: string) => Promise<unknown>
  listAutomations: (actor: Actor) => Promise<unknown[]>
  createAutomation: (
    actor: Actor,
    input: {
      id?: string
      name: string
      schedule?: string
      enabled?: boolean
      [key: string]: unknown
    }
  ) => Promise<unknown>
  deleteAutomation: (actor: Actor, id: string) => Promise<unknown>
  readQuota: (actor: Actor, taskKind?: 'chore' | 'ticket' | 'urgent') => Promise<OrcaQuotaReport>
}
