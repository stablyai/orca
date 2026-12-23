import { createAutoStartService } from '../auto-start'
import type {
  AutoStartService,
  Database,
  DefinitionService,
  EngineContext,
  WorkflowService
} from '../contracts'
import { createDefinitionService } from '../definitions'
import { createEventStore } from '../tickets'
import { createWorkflowService } from '../workflows'
import { syncDatabases } from '.'

function onCentral(context: EngineContext, central: Database) {
  const centralContext = { ...context, db: central }
  centralContext.events = createEventStore(centralContext)
  const thenCopy = async <T>(work: Promise<T>): Promise<T> => {
    const result = await work
    // The change is made; the periodic sync copies it if this attempt cannot.
    await syncDatabases(context.db, central).catch(() => undefined)
    return result
  }
  return { centralContext, thenCopy }
}

/** Workflows only change in the central database; ticket overrides stay on this computer. */
export function createCentralWorkflowService(
  context: EngineContext,
  central: Database
): WorkflowService {
  const { centralContext, thenCopy } = onCentral(context, central)
  const remote = createWorkflowService(centralContext)
  const local = createWorkflowService(context)
  return { ...local, save: (actor, input) => thenCopy(remote.save(actor, input)) }
}

/** Organisation agents and skills only change in the central database. */
export function createCentralDefinitionService(
  context: EngineContext,
  central: Database
): DefinitionService {
  const { centralContext, thenCopy } = onCentral(context, central)
  const remote = createDefinitionService(centralContext)
  const local = createDefinitionService(context)
  return {
    ...local,
    save: (actor, input) => thenCopy(remote.save(actor, input)),
    setDisabled: (actor, kind, name, disabled) =>
      thenCopy(remote.setDisabled(actor, kind, name, disabled))
  }
}

/** Auto-start only changes in the central database; tickets here go by the copy. */
export function createCentralAutoStartService(
  context: EngineContext,
  central: Database
): AutoStartService {
  const { centralContext, thenCopy } = onCentral(context, central)
  const remote = createAutoStartService(centralContext)
  const local = createAutoStartService(context)
  return { ...local, set: (actor, enabled) => thenCopy(remote.set(actor, enabled)) }
}
