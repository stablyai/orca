import { access } from 'node:fs/promises'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { OrchestrationDb, OrchestrationDbOptions } from './orchestration-db'
import { orchestrationDbFile } from './orchestration-db-file'
import { prepareOrchestrationSchemaOffMain } from './schema-prep/orchestration-schema-prep-client'

type OrchestrationDbClass = new (
  dbPath: (string & {}) | ':memory:',
  options?: OrchestrationDbOptions
) => OrchestrationDb

let loadedClass: OrchestrationDbClass | null = null
let loading: Promise<OrchestrationDbClass> | null = null

/** Called as orchestration-db evaluates, so any importer of it also makes the class available. */
export function registerOrchestrationDbClass(value: OrchestrationDbClass): void {
  loadedClass = value
}

/** Every path that may create the database awaits this first. Null once loaded, so hot paths
 *  skip the await and keep their ordering. */
export function orchestrationDbClassLoading(): Promise<unknown> | null {
  return loadedClass ? null : loadOrchestrationDbClass()
}

/** Whether the database code has loaded. Hosts load it before construction when a database file
 *  exists; for a file appearing later this starts the load, for the next caller. */
export function orchestrationDbClassLoaded(): boolean {
  if (!loadedClass) {
    void loadOrchestrationDbClass().catch(() => undefined)
  }
  return loadedClass !== null
}

/** A path that did not await the load gets a refusal it can retry. */
export function constructOrchestrationDb(
  dbPath: string,
  options?: OrchestrationDbOptions
): OrchestrationDb {
  if (!loadedClass) {
    void loadOrchestrationDbClass().catch(() => undefined)
    throw new Error('The orchestration database is still loading. Try again.')
  }
  return new loadedClass(dbPath, options)
}

/** For sync hooks that may create the database: runs now, or once its code has loaded. */
export function whenOrchestrationDbClassLoads(run: () => void): void {
  if (loadedClass) {
    run()
    return
  }
  void loadOrchestrationDbClass()
    .then(() => run())
    .catch((error: unknown) =>
      console.warn('[orchestration] deferred database write failed', error)
    )
}

/** Keeps the database graph out of startup until a profile has or creates an orchestration DB. */
export function loadOrchestrationDbClass(): Promise<OrchestrationDbClass> {
  if (loadedClass) {
    return Promise.resolve(loadedClass)
  }
  const pending = (loading ??= import('./orchestration-db')
    .then(({ OrchestrationDb }) => {
      loadedClass = OrchestrationDb
      return OrchestrationDb
    })
    .catch((error: unknown) => {
      if (loading === pending) {
        loading = null
      }
      throw error
    }))
  return pending
}

/** Before a host constructs its runtime: restart recovery opens an existing database, and bots'
 *  connector turns may create one, synchronously. Prepare existing DB schemas off main in parallel. */
export async function loadOrchestrationDbClassIfPresent(
  store: { getBots?: () => readonly unknown[] },
  userDataPath: string = getAppEnvironment().getPath('userData')
): Promise<void> {
  const dbPath = orchestrationDbFile(userDataPath)
  if (await fileExists(dbPath)) {
    await Promise.all([loadOrchestrationDbClass(), prepareOrchestrationSchemaOffMain(dbPath)])
    return
  }
  if ((store.getBots?.().length ?? 0) > 0) {
    await loadOrchestrationDbClass()
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
