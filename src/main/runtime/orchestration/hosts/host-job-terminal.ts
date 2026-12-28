import type { OrcaRuntimeService } from '../../orca-runtime'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import { readHostIncarnation } from '../../hosts/host-incarnation'

/** Where a job runs, as placed: every call there is fenced to this pairing. */
export type JobTarget = {
  environmentId: string
  peerFingerprint: string | null
  pairingRevision: number | null
}

/** The host behind the job's environment is no longer the one it was placed on. */
export class JobHostChangedError extends Error {}

/** What a job needs of its host's terminals, here or on a paired server. */
export type JobTerminalCalls = {
  /** Idempotent per job ID: a retry adopts the terminal an earlier try made. */
  create(input: {
    worktree: string
    command: string
    title: string
    jobId: string
    /** Remote only: the job's gateway token and Git/npm settings. */
    env?: Record<string, string>
  }): Promise<string>
  /** Waits up to timeoutMs for the command to end. */
  waitExit(handle: string, timeoutMs: number): Promise<{ exited: boolean; exitCode: number | null }>
  tail(handle: string, lines: number): Promise<string[]>
  /** The host's incarnation as it answers now, never a cached lease's. */
  incarnation(): Promise<string | null>
}

// Room for the answer after a remote wait that ran its full time.
const CALL_MARGIN_MS = 10_000
const CREATE_TIMEOUT_MS = 60_000
// The client identity local job terminals are deduplicated under.
const LOCAL_JOB_CLIENT = 'orchestration-jobs'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined
}

function exitOf(wait: unknown): { exited: boolean; exitCode: number | null } {
  const code = field(wait, 'exitCode')
  return {
    exited: field(wait, 'satisfied') === true,
    exitCode: typeof code === 'number' ? code : null
  }
}

function tailOf(read: unknown): string[] {
  const tail = field(read, 'tail')
  return Array.isArray(tail) ? tail.filter((line): line is string => typeof line === 'string') : []
}

/** The last lines of a terminal's show preview, which keeps them after its process exited. */
function previewTail(show: unknown, lines: number): string[] {
  const preview = field(show, 'preview')
  if (typeof preview !== 'string' || lines <= 0) {
    return []
  }
  const all = preview.split(/\r?\n/).map((line) => line.trimEnd())
  while (all.length > 0 && all.at(-1) === '') {
    all.pop()
  }
  return all.slice(-lines)
}

/** A read of an exited job's terminal can come back empty; its show preview still has the end. */
async function tailOrPreview(
  read: () => Promise<string[]>,
  show: () => Promise<unknown>,
  lines: number
): Promise<string[]> {
  const tail = await read()
  return tail.length > 0 ? tail : previewTail(await show(), lines)
}

function localCalls(runtime: OrcaRuntimeService): JobTerminalCalls {
  return {
    create: async ({ worktree, command, title, jobId }) =>
      (
        await runtime.parts.launches.dedupeTerminalCreate(
          LOCAL_JOB_CLIENT,
          worktree,
          jobId,
          true,
          (selector, handle) =>
            runtime.parts.launches.createTerminal(selector, {
              command,
              title,
              ...(handle ? { preAllocatedHandle: handle } : {})
            })
        )
      ).handle,
    waitExit: async (handle, timeoutMs) =>
      exitOf(await runtime.parts.input.waitForTerminal(handle, { condition: 'exit', timeoutMs })),
    tail: (handle, lines) =>
      tailOrPreview(
        async () => tailOf(await runtime.parts.queries.readTerminal(handle, { limit: lines })),
        () => runtime.parts.queries.showTerminal(handle),
        lines
      ),
    incarnation: async () => readHostIncarnation()
  }
}

function remoteCalls(runtime: OrcaRuntimeService, target: JobTarget): JobTerminalCalls {
  const call = async (method: string, params: unknown, timeoutMs: number) => {
    const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(
      target.environmentId
    )
    if (server.peerFingerprint !== target.peerFingerprint) {
      throw new JobHostChangedError(`${server.name} was paired again since the job was placed.`)
    }
    return runtime.parts.orchestration.callOrchestrationWorkerServer(
      target.environmentId,
      method,
      params,
      timeoutMs,
      undefined,
      target.pairingRevision === null
        ? undefined
        : { expectedEnvironmentPairingRevision: target.pairingRevision }
    )
  }
  return {
    create: async ({ worktree, command, title, jobId, env }) => {
      const created = await call(
        'terminal.create',
        {
          worktree,
          command,
          title,
          ...(env ? { env } : {}),
          keepOpen: true,
          clientMutationId: jobId,
          reconcileExisting: true
        },
        CREATE_TIMEOUT_MS
      )
      const handle = field(field(created, 'terminal'), 'handle')
      if (typeof handle !== 'string') {
        throw new Error('The host created no terminal for the job.')
      }
      return handle
    },
    waitExit: async (handle, timeoutMs) =>
      exitOf(
        field(
          await call(
            'terminal.wait',
            { terminal: handle, for: 'exit', timeoutMs },
            timeoutMs + CALL_MARGIN_MS
          ),
          'wait'
        )
      ),
    tail: (handle, lines) =>
      tailOrPreview(
        async () =>
          tailOf(
            field(
              await call('terminal.read', { terminal: handle, limit: lines }, CALL_MARGIN_MS),
              'terminal'
            )
          ),
        async () =>
          field(await call('terminal.show', { terminal: handle }, CALL_MARGIN_MS), 'terminal'),
        lines
      ),
    incarnation: async () => {
      const incarnation = field(
        await call('status.get', undefined, CALL_MARGIN_MS),
        'hostIncarnation'
      )
      return typeof incarnation === 'string' ? incarnation : null
    }
  }
}

export function jobTerminalCalls(runtime: OrcaRuntimeService, target: JobTarget): JobTerminalCalls {
  return target.environmentId === COORDINATOR_HOST_ID
    ? localCalls(runtime)
    : remoteCalls(runtime, target)
}

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`
}

/**
 * The line typed into the host's shell: the job's command run whole by sh, replacing the shell, so
 * the terminal ends with the command's own status whatever it ends with (a `;`, a comment).
 * Null for a host that is not known to have sh.
 */
export function jobShellCommand(command: string, os: string | null): string | null {
  if (os === null || os === 'win32') {
    return null
  }
  return `exec sh -c ${shellQuote(command)}`
}
