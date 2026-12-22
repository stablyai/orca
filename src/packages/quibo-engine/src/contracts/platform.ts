import type { EngineBuild } from './remote'

export type EngineConfig = {
  /** Only ever explicit: the engine reads no ambient database settings. */
  dsn: string
  /** Central database that grants claims; `dsn` then becomes its local copy. */
  centralDsn?: string
  /** 127.0.0.1 or this machine's Tailscale address. */
  host: string
  port: number
  runner: 'fake' | 'orca' | 'herdr'
  /** Module-specific settings, validated by the module that reads them. */
  options: Record<string, unknown>
  /** The code this engine runs, sent by `/connect`; defaults to the stamp in dist/build-info.json. */
  build?: EngineBuild
}

/** Admin DSN the test harness uses to create and drop temporary databases. */
export const TEST_DSN_ENV = 'QUIBO_ENGINE_TEST_DSN'

export type Clock = { now: () => Date }

export type SqlRow = Record<string, unknown>

export type Queryable = {
  query: <Row extends SqlRow = SqlRow>(sql: string, params?: unknown[]) => Promise<Row[]>
}

export type Database = Queryable & {
  /** Work runs again after a deadlock or serialization failure unless `rerun` is false. */
  transaction: <T>(work: (tx: Queryable) => Promise<T>, options?: { rerun?: boolean }) => Promise<T>
  /** Runs pending migrations under a lock; refuses a newer schema. */
  migrate: () => Promise<void>
  schemaVersion: () => Promise<number>
  close: () => Promise<void>
}
