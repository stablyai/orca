import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { redactSecrets } from '../../redaction'

export type HerdrExec = (
  program: string,
  args: string[],
  cwd?: string,
  env?: Record<string, string>,
  timeoutMs?: number
) => Promise<{ code: number | null; stdout: string; stderr: string }>

export const execProcess: HerdrExec = async (program, args, cwd, env, timeoutMs = 120_000) => {
  const result = await runProcess({
    program,
    args,
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
    timeoutMs,
    maxOutputBytes: 8 * 1024 * 1024,
    killOnOutputLimit: true
  })
  return {
    code: result.timedOut || result.outputTruncated ? null : result.code,
    stdout: result.stdout,
    stderr: result.stderr
  }
}

const created = z.object({
  workspace: z.object({ workspace_id: z.string() }),
  root_pane: z.object({ pane_id: z.string() })
})
const agents = z.object({
  agents: z.array(
    z.object({
      pane_id: z.string(),
      name: z.string().nullish(),
      cwd: z.string().nullish(),
      foreground_cwd: z.string().nullish(),
      agent_status: z.string(),
      agent_session: z.object({ agent: z.string(), value: z.string() }).nullish()
    })
  )
})
const panes = z.object({
  panes: z.array(z.object({ pane_id: z.string(), workspace_id: z.string() }))
})
const failure = z.object({ error: z.object({ code: z.string(), message: z.string() }) })

export type AgentRow = z.infer<typeof agents>['agents'][number]

function reasonOf(stderr: string): string {
  try {
    const { error } = failure.parse(JSON.parse(stderr))
    return `${error.code}: ${error.message}`
  } catch {
    return stderr.trim().slice(0, 200) || 'no reason given'
  }
}

const UNTIL_TAKEN = ['working', 'blocked', 'done'].flatMap((state) => ['--until', state])

export function createHerdrCli(program: string, session: string | undefined, exec: HerdrExec) {
  const prefix = session ? ['--session', session] : []

  async function run(...args: string[]): Promise<string> {
    const { code, stdout, stderr } = await exec(program, [...prefix, ...args])
    if (code !== 0) {
      throw new Error(`herdr ${args[0]} ${args[1]} failed: ${reasonOf(stderr)}`)
    }
    return stdout
  }

  async function read<T>(schema: z.ZodType<T>, ...args: string[]): Promise<T> {
    return schema.parse(JSON.parse(await run(...args)).result)
  }

  return {
    createWorkspace: (cwd: string, label: string) =>
      read(created, 'workspace', 'create', '--cwd', cwd, '--label', label, '--no-focus'),
    agents: async () => (await read(agents, 'agent', 'list')).agents,
    panes: async () => (await read(panes, 'pane', 'list')).panes,
    startAgent: (name: string, kind: string, paneId: string) =>
      run('agent', 'start', name, '--kind', kind, '--pane', paneId),
    // Returning only once the agent has taken the prompt is what makes a later `idle` mean finished.
    prompt: (name: string, text: string) =>
      run('agent', 'prompt', name, text, '--wait', ...UNTIL_TAKEN, '--timeout', '60000'),
    // Unwrapped, so a secret split over two screen lines is still whole when it is redacted.
    readPane: (paneId: string, lines: number) =>
      run(
        'pane',
        'read',
        paneId,
        '--source',
        'recent-unwrapped',
        '--lines',
        String(lines),
        '--format',
        'text'
      ).then(redactSecrets),
    closePane: (paneId: string) => run('pane', 'close', paneId)
  }
}
