import { probeHealth, type ComponentHealth } from '../bridge/health'
import { connectMessagesClient, type MessagesClient } from '../bridge/mcp-client'
import { createPgReader, type PgReader } from '../bridge/pg-reader'
import { createTicketCli, type TicketCli } from '../bridge/ticket-cli'
import { loadHubConfig, type HubConfig } from './schema'

export class ProjectClosedError extends Error {
  override name = 'ProjectClosedError'
  constructor(root: string) {
    super(`Project ${root} is no longer active`)
  }
}

/** One project's bindings. Connections open on first use and die with the session. */
export type ProjectSession = {
  config: HubConfig
  /** Undefined when the project has no engine / postgres / mcp. */
  tickets?: TicketCli
  postgres?: () => Promise<PgReader>
  mcp?: () => Promise<MessagesClient>
  health: (options?: { timeoutMs?: number }) => Promise<ComponentHealth[]>
}

function connection<T extends { close: () => Promise<void> }>(
  root: string,
  open: () => Promise<T>
) {
  let pending: Promise<T> | undefined
  let closed = false
  return {
    async get(): Promise<T> {
      if (closed) {
        throw new ProjectClosedError(root)
      }
      // A failed attempt is forgotten so the next call retries.
      pending ??= open().catch((error: unknown) => {
        pending = undefined
        throw error
      })
      const client = await pending
      // The project may have been switched away while this was opening.
      if (closed) {
        throw new ProjectClosedError(root)
      }
      return client
    },
    async close(): Promise<void> {
      closed = true
      const client = await pending?.catch(() => undefined)
      await client?.close()
    }
  }
}

function openSession(config: HubConfig, env: NodeJS.ProcessEnv | undefined) {
  const { root, engine, mcp, heartbeats } = config
  const postgres = config.postgres && { dsn: config.postgres.dsn, env }
  const reader = postgres && connection(root, () => createPgReader(postgres))
  const messages = mcp && connection(root, () => connectMessagesClient(mcp, { cwd: root }))
  const session: ProjectSession = {
    config,
    tickets: engine === undefined ? undefined : createTicketCli({ engineRoot: engine, env }),
    postgres: reader?.get,
    mcp: messages?.get,
    health: (probe) => probeHealth({ root, mcp, postgres, heartbeats, ...probe })
  }
  return {
    session,
    close: async () => {
      await Promise.allSettled([reader?.close(), messages?.close()])
    }
  }
}

export function createProjectSwitcher(options: { env?: NodeJS.ProcessEnv } = {}) {
  let active: ReturnType<typeof openSession> | undefined
  return {
    current: (): ProjectSession | undefined => active?.session,
    /** An unreadable hub rejects and leaves the current project active. */
    async switchTo(root: string): Promise<ProjectSession> {
      // No await before the swap, so overlapping switches apply in call order.
      const next = openSession(loadHubConfig(root), options.env)
      const previous = active
      active = next
      await previous?.close()
      return next.session
    },
    async close(): Promise<void> {
      const previous = active
      active = undefined
      await previous?.close()
    }
  }
}
