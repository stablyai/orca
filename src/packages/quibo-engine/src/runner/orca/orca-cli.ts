import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { redactSecrets } from '../../redaction'

/** Runs a program with an argument array; never through a shell. */
export type Exec = (
  program: string,
  args: string[],
  cwd?: string,
  env?: Record<string, string>,
  timeoutMs?: number
) => Promise<{ code: number | null; stdout: string; stderr?: string }>

export const execProcess: Exec = async (program, args, cwd, env, timeoutMs = 120_000) => {
  const result = await runProcess({
    program,
    args,
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
    timeoutMs,
    maxOutputBytes: 8 * 1024 * 1024,
    killOnOutputLimit: true
  })
  const complete = !result.timedOut && !result.outputTruncated
  return {
    code: complete ? result.code : null,
    stdout: result.stdout,
    stderr: result.stderr
  }
}

export function defaultOrcaCli(platform: NodeJS.Platform = process.platform): string {
  return platform === 'linux' ? 'orca-ide' : platform === 'win32' ? 'orca.cmd' : 'quibo'
}

/** The Quibo app's userData folder, which the CLI must be pointed at to find the running app. */
export function defaultQuiboUserDataPath(
  platform: NodeJS.Platform = process.platform,
  homeDir = homedir(),
  appDataEnv = process.env.APPDATA,
  configHome = process.env.XDG_CONFIG_HOME,
  exists: (path: string) => boolean = existsSync
): string {
  const appData =
    platform === 'darwin'
      ? join(homeDir, 'Library', 'Application Support')
      : platform === 'win32'
        ? (appDataEnv ?? join(homeDir, 'AppData', 'Roaming'))
        : configHome || join(homeDir, '.config')
  const quibo = join(appData, 'Quibo')
  const legacy = join(appData, 'orca')
  // Before #340 the app used the legacy folder; keep finding it until Quibo has run here.
  return !exists(quibo) && exists(legacy) ? legacy : quibo
}

const envelope = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional()
})

const terminalList = z.object({
  terminals: z.array(
    z.object({
      handle: z.string(),
      worktreeId: z.string(),
      tabId: z.string().optional(),
      leafId: z.string().optional(),
      connected: z.boolean(),
      exitCause: z.object({ kind: z.string() }).nullish(),
      verdict: z.string().nullish(),
      lastOutputAt: z.number().nullish()
    })
  ),
  truncated: z.boolean()
})
// Redacted as it is read: a waiting question is compared with the stored one, and all else follows it.
const agentText = z.string().transform(redactSecrets).nullish()
const worktreePs = z.object({
  worktrees: z.array(
    z.object({
      worktreeId: z.string(),
      agents: z
        .array(
          z.object({
            paneKey: z.string(),
            address: z.string().optional(),
            state: z.string(),
            prompt: agentText,
            lastAssistantMessage: agentText,
            toolName: z.string().nullish(),
            toolInput: agentText,
            interrupted: z.boolean().optional(),
            restoredUnconfirmed: z.boolean().optional(),
            updatedAt: z.number().nullish()
          })
        )
        .default([])
    })
  )
})
const terminalRead = z.object({ terminal: z.object({ tail: z.array(z.string()) }) })
const worktree = z.object({ id: z.string(), path: z.string(), branch: z.string() })
const worktreeList = z.object({ worktrees: z.array(worktree), truncated: z.boolean().optional() })
const launch = z.object({
  outcome: z.object({ handle: z.string(), paneKey: z.string().optional() }),
  worktreeId: z.string(),
  prompt: z.object({ outcome: z.string() }).optional()
})
const worktreeCreate = z.object({ worktree: worktree.optional() })

export type AgentRow = z.infer<typeof worktreePs>['worktrees'][number]['agents'][number]
export type TerminalRow = z.infer<typeof terminalList>['terminals'][number]

export type OrcaCliOptions = {
  /** Short TTL cache for read-only list polls (terminals / agents). Defaults to 2000 ms. */
  listCacheTtlMs?: number
  now?: () => number
}

const DEFAULT_LIST_CACHE_TTL_MS = 2_000

export function createOrcaCli(
  program: string,
  exec: Exec,
  userDataPath: string,
  options: OrcaCliOptions = {}
) {
  const env = { ORCA_USER_DATA_PATH: userDataPath }
  const listCacheTtlMs = Math.max(0, options.listCacheTtlMs ?? DEFAULT_LIST_CACHE_TTL_MS)
  const now = options.now ?? (() => Date.now())
  const inFlight = new Map<string, Promise<unknown>>()
  const cache = new Map<string, { value: unknown; expiresAt: number }>()

  function invalidateListCache(): void {
    cache.clear()
  }

  function cachedCall<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
    if (listCacheTtlMs > 0) {
      const hit = cache.get(key)
      if (hit && hit.expiresAt > now()) {
        return Promise.resolve(hit.value as T)
      }
    }
    const existing = inFlight.get(key)
    if (existing) {
      return existing as Promise<T>
    }
    const promise = fetcher()
      .then((value) => {
        if (listCacheTtlMs > 0) {
          cache.set(key, { value, expiresAt: now() + listCacheTtlMs })
        }
        return value
      })
      .finally(() => {
        inFlight.delete(key)
      })
    inFlight.set(key, promise)
    return promise
  }

  async function call<T>(schema: z.ZodType<T>, args: string[]): Promise<T> {
    const { code, stdout } = await exec(program, [...args, '--json'], undefined, env)
    let reply: z.infer<typeof envelope>
    try {
      reply = envelope.parse(JSON.parse(stdout))
    } catch {
      throw new Error(`orca ${args[0]} ${args[1]} gave no readable reply (exit ${code})`)
    }
    if (!reply.ok) {
      throw new Error(
        `orca ${args[0]} ${args[1]} failed: ${reply.error?.code} ${reply.error?.message}`
      )
    }
    return schema.parse(reply.result)
  }
  // `--flag=value` keeps a value that starts with a dash from being read as a flag.
  return {
    addRepo: (path: string, kind: 'git' | 'folder') =>
      call(z.unknown(), ['repo', 'add', `--path=${path}`, `--kind=${kind}`]),
    terminals: () =>
      cachedCall('terminals', () => call(terminalList, ['terminal', 'list', '--limit=1000'])),
    agents: () => cachedCall('agents', () => call(worktreePs, ['worktree', 'ps', '--limit=1000'])),
    worktrees: (repoPath: string) =>
      call(worktreeList, ['worktree', 'list', `--repo=path:${repoPath}`, '--limit=1000']),
    createWorktree: (input: {
      repoPath: string
      name: string
      branch: string
      baseBranch?: string
      setup: string
    }) =>
      call(worktreeCreate, [
        'worktree',
        'create',
        `--name=${input.name}`,
        `--repo=path:${input.repoPath}`,
        `--branch=${input.branch}`,
        ...(input.baseBranch ? [`--base-branch=${input.baseBranch}`] : []),
        `--setup=${input.setup}`,
        '--no-parent'
      ]),
    launchAgent: async (worktreeSelector: string, agent: string, prompt: string) => {
      try {
        return await call(launch, [
          'agent',
          'launch',
          `--agent=${agent}`,
          `--worktree=${worktreeSelector}`,
          `--prompt=${prompt}`,
          '--surface=terminal'
        ])
      } finally {
        invalidateListCache()
      }
    },
    readTerminal: async (handle: string, limit: number) =>
      (await call(terminalRead, ['terminal', 'read', `--terminal=${handle}`, `--limit=${limit}`]))
        .terminal,
    closeTerminal: async (handle: string) => {
      try {
        return await call(z.unknown(), ['terminal', 'close', `--terminal=${handle}`])
      } finally {
        invalidateListCache()
      }
    },
    removeWorktree: async (id: string) => {
      try {
        return await call(z.unknown(), ['worktree', 'rm', `--worktree=id:${id}`])
      } finally {
        invalidateListCache()
      }
    }
  }
}

export type OrcaCli = ReturnType<typeof createOrcaCli>
