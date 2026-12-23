import type { Broker } from '../broker'
import type { EnvironmentService } from '../environments'
import type { ApprovalService } from './approvals'
import type { AutoStartService } from './auto-start'
import type { BudgetService } from './budget'
import type { DoctorSettingsService } from './doctor'
import type { ClaimService } from './claims'
import type { DefinitionService } from './definitions'
import type { EvaluationService } from './evaluations'
import type { GoalService } from './goals'
import type { ApiServer, Dispatcher, Recovery } from './lifecycle'
import type { Reconciler } from './reconciler'
import type { Authenticator, MachineService } from './machines'
import type { Clock, Database, EngineConfig } from './platform'
import type { RunnerHost } from './runner'
import type { EventStore, MemberService, TicketService } from './tickets'
import type { Triage } from './triage'
import type { OrcaBridgeService } from './orca'
import type { WorkflowService } from './workflows'

/**
 * Handed to every module factory. Modules are filled in after construction,
 * so read them inside methods, never while the factory runs.
 */
export type EngineContext = {
  config: EngineConfig
  clock: Clock
  db: Database
  events: EventStore
  tickets: TicketService
  members: MemberService
  claims: ClaimService
  /** Central only: brings the local copies up to date. */
  refresh?: () => Promise<void>
  machines: MachineService
  authenticator: Authenticator
  workflows: WorkflowService
  definitions: DefinitionService
  runner: RunnerHost
  /** Present only when a vault key is configured. */
  environments?: EnvironmentService
  approvals: ApprovalService
  autoStart: AutoStartService
  broker: Broker
  budget: BudgetService
  doctor: DoctorSettingsService
  goals: GoalService
  evaluations: EvaluationService
  dispatcher: Dispatcher
  recovery: Recovery
  reconciler: Reconciler
  /** Absent where a failed run has nobody to escalate to, as in most tests. */
  triage?: Triage
  orca: OrcaBridgeService
  api: ApiServer
}
