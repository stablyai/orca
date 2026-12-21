import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import type {
  HostAdapter,
  HostAgent,
  HostPlacement,
  HostRunner,
  HostSeat
} from '../bridge/host-contract'
import { openSessionRegistry, sessionRegistryPath } from '../sessions/session-registry'
import {
  AGENT_NAME,
  hostListSchema,
  OrcaError,
  parseOrcaAgents,
  parseOrcaResult,
  repoListSchema,
  terminalListSchema,
  worktreeHost,
  worktreeListSchema
} from './orca-reply'

const DEFAULT_TIMEOUT_MS = 20_000
const WAIT_POLL_MS = 1_000
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const LIST_LIMIT = '1000'
// Why: the command line is typed into whatever shell the pane runs, so nothing may need quoting.
const SHELL_SAFE_ARG = /^[A-Za-z0-9_.:=/@+-]+$/
const HANDLE_PREFIX = 'term_'

const createdSchema = z.looseObject({ terminal: z.looseObject({ handle: z.string() }) })

export type OrcaSpawnRequest = {
  name: string
  /** The worktree or folder workspace to open the pane in; a seat id. */
  seatId: string
  args?: readonly string[]
  /** Refused unless the seat is on this machine; omitted, the seat decides. */
  host?: HostPlacement
}

export type OrcaAdapter = HostAdapter & {
  /** The choices for `host`: this machine and the saved SSH runners. */
  hosts: () => Promise<HostRunner[]>
  /** Origin URL by repo id (the part of a seat id before `::`), SSH hosts included. */
  repoRemotes: () => Promise<ReadonlyMap<string, string>>
  /** Opens a new daemon-backed pane running the agent; returns its pane ID. */
  spawn: (request: OrcaSpawnRequest) => Promise<string>
}

export type OrcaAdapterOptions = {
  /** The app's CLI; defaults to its per-platform name on PATH. */
  program?: string
  env?: NodeJS.ProcessEnv
  /** Where spawned worker names are kept; defaults to the app's user data folder. */
  registryPath?: string
  /** The agent CLI that `spawn` and `start` run. */
  agentCommand?: string
  timeoutMs?: number
}

// Why: Linux ships `orca-ide` because `orca` is the GNOME screen reader; macOS ships it as `quibo`.
export function orcaCliName(platform: NodeJS.Platform): string {
  return platform === 'linux' ? 'orca-ide' : platform === 'win32' ? 'orca.cmd' : 'quibo'
}

export function isOrcaPaneId(target: string): boolean {
  return target.startsWith(HANDLE_PREFIX)
}

export function createOrcaAdapter(options: OrcaAdapterOptions = {}): OrcaAdapter {
  const env = options.env ?? process.env
  const program = options.program ?? orcaCliName(process.platform)
  const agentCommand = options.agentCommand ?? 'claude'
  const registryPath =
    options.registryPath ??
    (env.ORCA_USER_DATA_PATH ? sessionRegistryPath(env.ORCA_USER_DATA_PATH) : null)
  const registry = registryPath ? openSessionRegistry(registryPath) : null

  async function run(args: readonly string[]): Promise<string> {
    const command = `orca ${args.slice(0, 2).join(' ')}`
    const result = await runProcess({
      program,
      args: [...args, '--json'],
      env: options.env,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      killOnOutputLimit: true
    }).catch((error: unknown) => {
      throw new OrcaError('unavailable', `${command} could not run: ${String(error)}`)
    })
    if (result.timedOut) {
      throw new OrcaError('timeout', `${command} timed out`)
    }
    if (result.outputTruncated) {
      throw new OrcaError('output', `${command} printed more than the output limit`)
    }
    // A failed command still prints its envelope, which carries the reason.
    if (result.code !== 0 && !result.stdout.trim()) {
      throw new OrcaError('failed', result.stderr.trim() || `${command} exited ${result.code}`)
    }
    return result.stdout
  }

  async function call(args: readonly string[]): Promise<void> {
    parseOrcaResult(`orca ${args.slice(0, 2).join(' ')}`, await run(args), z.unknown())
  }

  const listTerminals = (): Promise<string> => run(['terminal', 'list', '--limit', LIST_LIMIT])
  const listWorktrees = (): Promise<string> => run(['worktree', 'ps', '--limit', LIST_LIMIT])

  const agents = async (): Promise<HostAgent[]> => {
    const [terminals, worktrees] = await Promise.all([listTerminals(), listWorktrees()])
    const names = new Map((registry?.list() ?? []).map((entry) => [entry.sessionId, entry.name]))
    return parseOrcaAgents(terminals, worktrees, names)
  }

  const worktreeRows = async () =>
    parseOrcaResult('orca worktree ps', await listWorktrees(), worktreeListSchema).worktrees

  const seats = async (): Promise<HostSeat[]> =>
    (await worktreeRows()).map((worktree) => ({
      id: worktree.worktreeId,
      label: worktree.displayName,
      paneCount: worktree.liveTerminalCount,
      focused: worktree.isActive,
      host: worktreeHost(worktree)
    }))

  const hosts = async (): Promise<HostRunner[]> =>
    parseOrcaResult(
      'orca host list',
      await run(['host', 'list']),
      hostListSchema
    ).hosts.flatMap<HostRunner>(({ kind, id, name }) => {
      if (kind === 'local') {
        return [{ id: 'local', label: name }]
      }
      return kind === 'ssh' ? [{ id: `ssh:${encodeURIComponent(id)}`, label: name }] : []
    })

  const repoRemotes = async (): Promise<ReadonlyMap<string, string>> => {
    const stdout = await run(['repo', 'list'])
    const { repos } = parseOrcaResult('orca repo list', stdout, repoListSchema)
    return new Map(
      repos.flatMap(({ id, gitRemoteIdentity: remote }) =>
        // The app prefers `upstream`, which says nothing about whose fork this is.
        remote?.remoteName === 'origin' ? [[id, remote.remoteUrl] as const] : []
      )
    )
  }

  // Why: a terminal runs where its worktree lives, so placement must never fall back to another row.
  async function seatSelector(seatId: string, host: HostPlacement): Promise<string> {
    const match = (await worktreeRows()).find(
      (worktree) => worktree.worktreeId === seatId && worktreeHost(worktree) === host
    )
    if (!match) {
      throw new OrcaError('invalid-argument', `seat ${seatId} is not on ${host}`)
    }
    return match.identity ? `identity:${match.identity.key}` : `id:${seatId}`
  }

  async function requirePaneHost(paneId: string, host: HostPlacement): Promise<void> {
    const { terminals } = parseOrcaResult(
      'orca terminal list',
      await listTerminals(),
      terminalListSchema
    )
    const seatId = terminals.find((terminal) => terminal.handle === paneId)?.worktreeId
    const rows = (await worktreeRows()).filter((worktree) => worktree.worktreeId === seatId)
    // A seat id on two hosts cannot tell which one owns the pane.
    if (rows.length === 0 || rows.some((worktree) => worktreeHost(worktree) !== host)) {
      throw new OrcaError('invalid-argument', `pane ${paneId} is not known to be on ${host}`)
    }
  }

  /** `target` is a pane ID or the name of exactly one agent. */
  async function handle(target: string): Promise<string> {
    if (isOrcaPaneId(target)) {
      return target
    }
    const named = (await agents()).filter((agent) => agent.name === target)
    if (named.length !== 1) {
      throw new OrcaError('failed', `${named.length} panes are named ${JSON.stringify(target)}`)
    }
    return named[0].paneId
  }

  function commandLine(args: readonly string[]): string {
    const unsafe = args.find((arg) => !SHELL_SAFE_ARG.test(arg))
    if (unsafe !== undefined) {
      throw new OrcaError(
        'invalid-argument',
        `not a plain agent argument: ${JSON.stringify(unsafe)}`
      )
    }
    return [agentCommand, ...args].join(' ')
  }

  function requireName(name: string): void {
    if (!AGENT_NAME.test(name)) {
      throw new OrcaError('invalid-argument', `not an agent name: ${JSON.stringify(name)}`)
    }
  }

  /** Records the name against the PTY session, which outlives the runtime's handle. */
  async function register(paneId: string, name: string): Promise<void> {
    const { terminals } = parseOrcaResult(
      'orca terminal list',
      await listTerminals(),
      terminalListSchema
    )
    const ptyId = terminals.find((terminal) => terminal.handle === paneId)?.ptyId
    if (ptyId) {
      registry?.set(name, ptyId)
    }
  }

  const send = async (target: string, flags: readonly string[]): Promise<void> => {
    await call(['terminal', 'send', '--terminal', await handle(target), ...flags])
  }

  return {
    kind: 'orca',
    where: async () => ({
      kind: 'orca',
      session: null,
      seatId: env.ORCA_WORKTREE_ID ?? null,
      paneId: env.ORCA_TERMINAL_HANDLE ?? null,
      inside: Boolean(env.ORCA_TERMINAL_HANDLE),
      reachable: await seats().then(
        () => true,
        () => false
      )
    }),
    agents,
    seats,
    hosts,
    repoRemotes,
    spawn: async ({ name, seatId, args = [], host }) => {
      requireName(name)
      if (!seatId) {
        throw new OrcaError('invalid-argument', 'a seat is required to open a pane')
      }
      const seat = host ? await seatSelector(seatId, host) : `id:${seatId}`
      const stdout = await run([
        'terminal',
        'create',
        `--worktree=${seat}`,
        `--title=${name}`,
        `--command=${commandLine(args)}`
      ])
      const { terminal } = parseOrcaResult('orca terminal create', stdout, createdSchema)
      await register(terminal.handle, name)
      return terminal.handle
    },
    start: async ({ paneId, name, args, host }) => {
      requireName(name)
      const line = commandLine(args)
      if (host) {
        await requirePaneHost(await handle(paneId), host)
      }
      await send(paneId, [`--text=${line}`, '--enter'])
      await register(paneId, name)
      // The CLI cannot tell a ready agent from one asking a startup question.
      return 'awaiting-input'
    },
    tell: async (target, text) => {
      if (!text) {
        throw new OrcaError('invalid-argument', 'the text to send is empty')
      }
      await send(target, [`--text=${text}`, '--enter'])
    },
    // Escape, not --interrupt: a second Ctrl-C would end the agent's session.
    interrupt: (target) => send(target, ['--text=\u001b']),
    wait: async ({ target, until, timeoutMs }) => {
      const paneId = await handle(target)
      const deadline = timeoutMs === undefined ? Infinity : Date.now() + timeoutMs
      for (;;) {
        const status = (await agents()).find((agent) => agent.paneId === paneId)?.status
        if (status === undefined) {
          throw new OrcaError('failed', `no agent in ${paneId}`)
        }
        if (until.includes(status)) {
          return status
        }
        if (Date.now() >= deadline) {
          throw new OrcaError('timeout', `waiting for ${target} timed out`)
        }
        await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS))
      }
    },
    focus: async (target) => {
      await call(['terminal', 'switch', '--terminal', await handle(target)])
    },
    close: async (paneId) => {
      if (!isOrcaPaneId(paneId)) {
        throw new OrcaError('invalid-argument', `not a pane id: ${JSON.stringify(paneId)}`)
      }
      await call(['terminal', 'close', '--terminal', paneId])
    }
  }
}
