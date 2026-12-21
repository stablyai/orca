import { z } from 'zod'
import {
  HostError,
  type HostAgent,
  type HostAgentStatus,
  type HostErrorKind
} from '../bridge/host-contract'
import { parseEngineWorkspace } from '../workers/worker-list'

export const AGENT_NAME = /^[a-z][a-z0-9_-]{0,31}$/

export const terminalListSchema = z.looseObject({
  terminals: z.array(
    z.looseObject({
      handle: z.string(),
      ptyId: z.string().nullish(),
      worktreeId: z.string(),
      worktreePath: z.string(),
      tabId: z.string(),
      leafId: z.string(),
      title: z.string().nullish(),
      paneTitle: z.string().nullish(),
      connected: z.boolean(),
      executionHostId: z.string().nullish(),
      agentIdentity: z.string().nullish().catch(null)
    })
  )
})

export const worktreeListSchema = z.looseObject({
  worktrees: z.array(
    z.looseObject({
      worktreeId: z.string(),
      displayName: z.string(),
      hostId: z.string().nullish(),
      identity: z.looseObject({ executionHostId: z.string(), key: z.string() }).nullish(),
      liveTerminalCount: z.number(),
      isActive: z.boolean().catch(false),
      agents: z
        .array(
          z.looseObject({
            paneKey: z.string(),
            address: z.string().nullish(),
            state: z.string(),
            agentType: z.string().nullish()
          })
        )
        .catch([])
    })
  )
})

export const repoListSchema = z.looseObject({
  repos: z.array(
    z.looseObject({
      id: z.string(),
      gitRemoteIdentity: z
        .looseObject({ remoteName: z.string(), remoteUrl: z.string() })
        .nullish()
        .catch(null)
    })
  )
})

export const hostListSchema = z.looseObject({
  hosts: z.array(z.looseObject({ kind: z.string(), id: z.string(), name: z.string() }))
})

/** `identity` wins over `hostId`, as it tells same-id worktrees on two hosts apart. */
export function worktreeHost(worktree: {
  hostId?: string | null
  identity?: { executionHostId: string } | null
}): string | undefined {
  return worktree.identity?.executionHostId ?? worktree.hostId ?? undefined
}

const envelopeSchema = z.union([
  z.looseObject({ ok: z.literal(true), result: z.unknown() }),
  z.looseObject({
    ok: z.literal(false),
    error: z.looseObject({ code: z.string(), message: z.string() })
  })
])

export class OrcaError extends HostError {
  constructor(kind: HostErrorKind, message: string, code: string | null = null) {
    super(kind, message, code)
    this.name = 'OrcaError'
  }
}

/** Unwraps a `--json` envelope. */
export function parseOrcaResult<T>(command: string, stdout: string, schema: z.ZodType<T>): T {
  let json: unknown
  try {
    json = JSON.parse(stdout)
  } catch {
    throw new OrcaError('output', `${command} did not print JSON`)
  }
  const envelope = envelopeSchema.safeParse(json)
  if (!envelope.success) {
    throw new OrcaError('output', `${command} printed an unexpected reply`)
  }
  if (!envelope.data.ok) {
    const { code, message } = envelope.data.error
    const kind = code === 'runtime_unavailable' ? 'unavailable' : 'failed'
    throw new OrcaError(kind, message, code)
  }
  const parsed = schema.safeParse(envelope.data.result)
  if (!parsed.success) {
    throw new OrcaError('output', `${command}: ${z.prettifyError(parsed.error)}`)
  }
  return parsed.data
}

function agentStatus(state: string | undefined): HostAgentStatus {
  if (state === 'working' || state === 'done') {
    return state
  }
  return state === 'blocked' || state === 'waiting' ? 'blocked' : 'unknown'
}

/** An Engine run's pane is never named, so it goes by its ticket workspace. */
function engineWorkspaceName(worktreePath: string): string | null {
  const folder = /[^\\/]+(?=[\\/]*$)/.exec(worktreePath)?.[0] ?? ''
  return parseEngineWorkspace(folder) ? folder.toLowerCase() : null
}

/** Joins `terminal list` with `worktree ps`; plain shells are left out. */
export function parseOrcaAgents(
  terminalsStdout: string,
  worktreesStdout: string,
  namesByPtyId: ReadonlyMap<string, string> = new Map()
): HostAgent[] {
  const { terminals } = parseOrcaResult('orca terminal list', terminalsStdout, terminalListSchema)
  const { worktrees } = parseOrcaResult('orca worktree ps', worktreesStdout, worktreeListSchema)
  const rows = worktrees.flatMap((worktree) => worktree.agents)
  return terminals.flatMap((terminal) => {
    const row = rows.find(
      (agent) =>
        agent.address === terminal.handle ||
        agent.paneKey === `${terminal.tabId}:${terminal.leafId}`
    )
    const registered = terminal.ptyId ? namesByPtyId.get(terminal.ptyId) : undefined
    if (!row && !terminal.agentIdentity && !registered) {
      return []
    }
    // Why: agents rewrite their titles, so the name recorded at spawn, or the Engine's workspace, wins.
    const titled = [terminal.paneTitle, terminal.title].find(
      (title) => title && AGENT_NAME.test(title)
    )
    return [
      {
        paneId: terminal.handle,
        seatId: terminal.worktreeId,
        name: registered ?? engineWorkspaceName(terminal.worktreePath) ?? titled ?? null,
        kind: row?.agentType ?? terminal.agentIdentity ?? null,
        cwd: terminal.worktreePath,
        status: agentStatus(row?.state),
        alive: terminal.connected,
        ...(terminal.executionHostId && { host: terminal.executionHostId })
      }
    ]
  })
}
