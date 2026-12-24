import { createApiServer } from './api'
import { createApprovalService } from './approvals'
import { createAutoStartService } from './auto-start'
import { createBroker } from './broker'
import { refuseOutsideBroker } from './broker/refuse-outside-broker'
import { createBudgetService } from './budget'
import { createClaimService } from './claims'
import type { Clock, EngineConfig, EngineContext } from './contracts'
import { createDatabase } from './db'
import {
  createCentralAutoStartService,
  createCentralClaimService,
  createCentralDefinitionService,
  createCentralMemberService,
  createCentralWorkflowService,
  startPeriodicSync,
  syncDatabases
} from './sync'
import { createDispatcher } from './dispatcher'
import { withStepEnvironments } from './dispatcher/step-environment'
import { createEnvironmentService, parseVaultKey } from './environments'
import { replayUnsent } from './dispatcher/unsent'
import { createDoctor } from './doctor'
import { createDoctorAgent } from './doctor/agents'
import { createDoctorSettings } from './doctor/settings'
import { createEvaluations } from './evaluations'
import { createGoalService } from './goals'
import { createAuthenticator, createMachineService } from './machines'
import { createReconciler } from './reconciler'
import { configuredPullRequests } from './reconciler/github'
import { createRecovery } from './recovery'
import { createTriage, createTriageAgent } from './triage'
import { createLessons } from './lessons'
import { createFakeRunner } from './runner/fake'
import { createHerdrRunner } from './runner/herdr'
import { createOrcaRunner } from './runner/orca'
import { createEventStore, createMemberService, createTicketService } from './tickets'
import { createWorkflowService } from './workflows'
import { createDefinitionService } from './definitions'
import { createOrcaBridgeService } from './orca-adapter/engine-link'

export type Engine = EngineContext & {
  start: () => Promise<{ url: string }>
  stop: () => Promise<void>
}

export function createEngine(
  config: EngineConfig,
  clock: Clock = { now: () => new Date() }
): Engine {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every other member is assigned below, before anyone can read it
  const context = { config, clock } as EngineContext
  context.db = createDatabase(context)
  context.events = createEventStore(context)
  context.tickets = createTicketService(context)
  const central = config.centralDsn
    ? createDatabase({ ...context, config: { ...config, dsn: config.centralDsn } }, 'central')
    : undefined
  context.members = central
    ? createCentralMemberService(context, central)
    : createMemberService(context)
  context.claims = central
    ? createCentralClaimService(context, central)
    : createClaimService(context)
  let stopSync: (() => Promise<void>) | undefined
  let stopping: Promise<void> | undefined
  context.refresh =
    central &&
    (async () => {
      await syncDatabases(context.db, central)
    })
  context.machines = createMachineService(context)
  context.authenticator = createAuthenticator(context)
  context.workflows = central
    ? createCentralWorkflowService(context, central)
    : createWorkflowService(context)
  context.definitions = central
    ? createCentralDefinitionService(context, central)
    : createDefinitionService(context)
  context.autoStart = central
    ? createCentralAutoStartService(context, central)
    : createAutoStartService(context)
  const runners = { fake: createFakeRunner, orca: createOrcaRunner, herdr: createHerdrRunner }
  if (typeof config.options.vaultKey === 'string') {
    context.environments = createEnvironmentService(
      context.db,
      parseVaultKey(config.options.vaultKey)
    )
  }
  context.broker = createBroker(context)
  context.runner = refuseOutsideBroker(
    context,
    withStepEnvironments(context, runners[config.runner](context))
  )
  context.approvals = createApprovalService(context)
  context.budget = createBudgetService(context)
  context.goals = createGoalService(context)
  context.doctor = createDoctorSettings(context)
  context.dispatcher = createDispatcher(context)
  const triage = createTriage(context, createTriageAgent(context))
  context.triage = triage
  const evaluations = createEvaluations(context, configuredPullRequests(context))
  context.evaluations = evaluations
  const lessons = createLessons(context)
  const recovery = createRecovery(context)
  context.recovery = recovery
  const doctor = createDoctor(context, createDoctorAgent(context))
  const reconciler = createReconciler(context, { onUnclearCase: doctor.onUnclearCase })
  context.reconciler = reconciler
  context.orca = createOrcaBridgeService(context)
  context.api = createApiServer(context)

  return {
    ...context,
    async start() {
      await context.db.migrate()
      if (central) {
        stopSync = await startPeriodicSync(context.db, central)
      }
      await doctor.start()
      // Before recovery, which would requeue a ticket whose result is still only on disk.
      await replayUnsent(context)
      await context.recovery.reconcile()
      // Why: a taken port must fail before any run is claimed, or stop() waits on that run.
      const url = await context.api.listen()
      await context.dispatcher.start()
      reconciler.start()
      evaluations.watch()
      lessons.watch()
      return url
    },
    stop() {
      // Why: a second caller (e.g. a repeated signal) must share the first shutdown, not close pools twice.
      stopping ??= (async () => {
        try {
          await context.api.close()
          recovery.stop()
          await reconciler.stop()
          await doctor.stop()
          await context.dispatcher.stop()
          await triage.stop()
          await evaluations.stop()
          await lessons.stop()
          await stopSync?.()
        } finally {
          await central?.close()
          await context.db.close()
        }
      })()
      return stopping
    }
  }
}
