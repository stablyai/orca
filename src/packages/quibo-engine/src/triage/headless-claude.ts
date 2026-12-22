import { tmpdir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'

const output = z.object({
  is_error: z.boolean().optional(),
  result: z.string().default(''),
  total_cost_usd: z.number().nonnegative().optional(),
  modelUsage: z
    .record(z.string(), z.object({ costUSD: z.number().catch(0) }))
    .optional()
    .catch(undefined)
})

export type HeadlessQuestion = {
  /** Names the process in errors, such as `triage`. */
  name: string
  command: string
  system: string
  /** Untrusted data, sent on stdin and never as an argument. */
  input: string
  maxCost: number
  model?: string
  timeoutMs: number
  signal: AbortSignal
}

/** The answer's text, with null for what the process did not report. */
export type HeadlessAnswer = { said: string; cost: number | null; model: string | null }

/** A run that gave no usable answer. A null cost means it may have spent money without saying. */
export class HeadlessFailedError extends Error {
  constructor(
    message: string,
    readonly cost: number | null
  ) {
    super(message)
    this.name = 'HeadlessFailedError'
  }
}

/** Null when the process printed no result, e.g. because it was killed. */
function readReply(stdout: string): z.infer<typeof output> | null {
  try {
    return output.parse(JSON.parse(stdout))
  } catch {
    return null
  }
}

/** The one that cost most: a run may also use a small model for its own housekeeping. */
function mainModel(usage: z.infer<typeof output>['modelUsage']): string | null {
  const [first] = Object.entries(usage ?? {}).sort(([, a], [, b]) => b.costUSD - a.costUSD)
  return first?.[0] ?? null
}

/** Claude Code, headless, with no tools, plugins, hooks or MCP servers, and a spend cap. */
export async function askHeadlessClaude(question: HeadlessQuestion): Promise<HeadlessAnswer> {
  const { name, model } = question
  const result = await runProcess({
    program: question.command,
    args: [
      '--print',
      '--safe-mode',
      '--strict-mcp-config',
      '--no-session-persistence',
      '--tools',
      '',
      '--output-format',
      'json',
      '--max-budget-usd',
      String(question.maxCost),
      '--system-prompt',
      question.system,
      ...(model ? ['--model', model] : [])
    ],
    cwd: tmpdir(),
    input: question.input,
    signal: question.signal,
    timeoutMs: question.timeoutMs,
    maxOutputBytes: 1024 * 1024,
    killOnOutputLimit: true
  })
  const reply = readReply(result.stdout)
  const cost = reply?.total_cost_usd ?? null
  if (!reply || result.code !== 0 || result.timedOut || result.outputTruncated) {
    const said = reply?.result ? `: ${reply.result.slice(0, 500)}` : ''
    throw new HeadlessFailedError(
      `The ${name} process did not finish (exit ${result.code})${said}`,
      cost
    )
  }
  if (reply.is_error) {
    throw new HeadlessFailedError(`The ${name} run failed: ${reply.result.slice(0, 500)}`, cost)
  }
  return { said: reply.result, cost, model: mainModel(reply.modelUsage) }
}

/** Models often fence their JSON, so take the outermost object. Throws when it is not `schema`. */
export function parseSaidJson<T>(said: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1)))
}
