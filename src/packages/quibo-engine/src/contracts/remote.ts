import type { ApprovalService } from './approvals'
import type { AutoStartService } from './auto-start'
import type { BrokerService } from './broker'
import type { BudgetService } from './budget'
import type { ClaimService } from './claims'
import type { DefinitionService } from './definitions'
import type { DoctorSettingsService } from './doctor'
import type { EvaluationService } from './evaluations'
import type { GoalService } from './goals'
import type { Dispatcher, Recovery } from './lifecycle'
import type { MachineService } from './machines'
import type { Reconciler } from './reconciler'
import type { Actor, TicketEvent } from './records'
import type { MemberService, TicketService } from './tickets'
import type { OrcaBridgeService } from './orca'
import type { WorkflowService } from './workflows'

/** The server supplies the actor from the request token, never the caller. */
export type Remote<Service> = {
  [Method in keyof Service]: Service[Method] extends (
    actor: Actor,
    ...args: infer Args
  ) => infer Result
    ? (...args: Args) => Result
    : never
}

/** Everything the Engine API exposes; the wire method name is `<group>.<method>`. */
export type EngineOperations = {
  tickets: Remote<TicketService>
  members: Remote<MemberService>
  claims: Remote<Omit<ClaimService, 'expired' | 'renew'>>
  machines: Remote<MachineService>
  workflows: Remote<Omit<WorkflowService, 'eligibility'>>
  definitions: Remote<Omit<DefinitionService, 'enabled'>>
  approvals: Remote<ApprovalService>
  autoStart: Remote<AutoStartService>
  broker: Remote<BrokerService>
  budget: Remote<BudgetService>
  doctor: Remote<DoctorSettingsService>
  goals: Remote<GoalService>
  evaluations: Remote<EvaluationService>
  dispatcher: Remote<Pick<Dispatcher, 'launch' | 'waitingToSync'>>
  recovery: Remote<Pick<Recovery, 'cancel' | 'remove'>>
  reconciler: Remote<Reconciler>
  orca: Remote<OrcaBridgeService>
}

export type ClientOptions = { url: string; token: string; version: string }

export type ConnectionState =
  | 'connecting'
  | 'online'
  | 'offline'
  | 'unauthorized'
  | 'update-required'

/** The code an engine runs, stamped at build. Engines before Q-384 send none; any field may be missing. */
export type EngineBuild = {
  /** Quibo's version (the repo's package.json) the engine was built from. */
  version?: string
  commit?: string
  /** Committer time of `commit`, ISO 8601: how old the code is, unlike `builtAt`. */
  commitTime?: string
  builtAt?: string
}

/** While offline, changes are rejected and nothing is queued. */
export type EngineClient = EngineOperations & {
  connect: () => Promise<void>
  close: () => void
  state: () => ConnectionState
  /** The engine's own words while the state is `update-required`. */
  problem: () => string | null
  /** Asked each time: turning Run agents on changes what a token may do. */
  actor: () => Promise<Actor>
  /** The code the engine runs; null from engines that do not say (before Q-384). */
  build: () => Promise<EngineBuild | null>
  onState: (listener: (state: ConnectionState) => void) => () => void
  onEvent: (listener: (event: TicketEvent) => void) => () => void
}
