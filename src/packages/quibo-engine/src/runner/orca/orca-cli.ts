import { runProcess } from '@orca/process-host'
import { z } from 'zod'

/** Runs a program with an argument array; never through a shell. */
export type Exec = (
  program: string,
  args: string[],
  cwd?: string
) => Promise<{ code: number | null; stdout: string }>

export const execProcess: Exec = async (program, args, cwd) => {
  const result = await runProcess({
    program,
    args,
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeoutMs: 120_000,
    maxOutputBytes: 8 * 1024 * 1024,
    killOnOutputLimit: true
  })
  const complete = !result.timedOut && !result.outputTruncated
  return { code: complete ? result.code : null, stdout: result.stdout }
}

export function defaultOrcaCli(platform: NodeJS.Platform = process.platform): string {
  return platform === 'linux' ? 'orca-ide' : platform === 'win32' ? 'orca.cmd' : 'orca'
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
            prompt: z.string().nullish(),
            lastAssistantMessage: z.string().nullish(),
            interrupted: z.boolean().optional(),
            restoredUnconfirmed: z.boolean().optional(),
            updatedAt: z.number().nullish()
          })
        )
        .default([])
    })
  )
})
const worktree = z.object({ id: z.string(), path: z.string(), branch: z.string() })
const worktreeList = z.object({ worktrees: z.array(worktree), truncated: z.boolean().optional() })
const launch = z.object({
  outcome: z.object({ handle: z.string(), paneKey: z.string().optional() }),
  worktreeId: z.string(),
  prompt: z.object({ outcome: z.string() }).optional()
})
// Current hosts answer `launch`; older ones name the terminal beside the worktree.
const worktreeCreate = z.object({
  worktree: worktree.optional(),
  launch: launch.optional(),
  startupTerminal: z
    .object({ handle: z.string().optional(), paneKey: z.string().nullish() })
    .optional(),
  agentTerminalHandle: z.string().optional()
})

export type TerminalRow = z.infer<typeof terminalList>['terminals'][number]

export function createOrcaCli(program: string, exec: Exec) {
  async function call<T>(schema: z.ZodType<T>, args: string[]): Promise<T> {
    const { code, stdout } = await exec(program, [...args, '--json'])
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
    terminals: () => call(terminalList, ['terminal', 'list', '--limit=1000']),
    agents: () => call(worktreePs, ['worktree', 'ps', '--limit=1000']),
    worktrees: (repoPath: string) =>
      call(worktreeList, ['worktree', 'list', `--repo=path:${repoPath}`, '--limit=1000']),
    createWorktree: (input: {
      repoPath: string
      name: string
      branch: string
      baseBranch?: string
      agent: string
      prompt: string
      setup: string
    }) =>
      call(worktreeCreate, [
        'worktree',
        'create',
        `--name=${input.name}`,
        `--repo=path:${input.repoPath}`,
        `--branch=${input.branch}`,
        ...(input.baseBranch ? [`--base-branch=${input.baseBranch}`] : []),
        `--agent=${input.agent}`,
        `--prompt=${input.prompt}`,
        `--setup=${input.setup}`,
        '--surface=terminal',
        '--no-parent'
      ]),
    launchAgent: (worktreeSelector: string, agent: string, prompt: string) =>
      call(launch, [
        'agent',
        'launch',
        `--agent=${agent}`,
        `--worktree=${worktreeSelector}`,
        `--prompt=${prompt}`,
        '--surface=terminal'
      ]),
    closeTerminal: (handle: string) =>
      call(z.unknown(), ['terminal', 'close', `--terminal=${handle}`]),
    removeWorktree: (id: string) => call(z.unknown(), ['worktree', 'rm', `--worktree=id:${id}`])
  }
}

export type OrcaCli = ReturnType<typeof createOrcaCli>
