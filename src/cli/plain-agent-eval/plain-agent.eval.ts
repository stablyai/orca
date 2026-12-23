// Opt-in benchmark: does a plain agent do Orca jobs right with the `orca-cli` guide of a checkout?
// Spends real agent usage. Finished runs are appended to the output file, and a rerun skips them.
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { it } from 'vitest'
import { parseEvalAgent } from '../bot-automation-eval/bot-automation-eval-host'
import { PLAIN_SCENARIOS, type PlainScenario } from './plain-agent-eval-scenarios'
import { prepareArm } from './plain-agent-eval-cli-bundle'
import { runPlainJob } from './plain-agent-eval-run'

const list = (value: string | undefined): string[] => value?.split(',').filter(Boolean) ?? []
const need = (name: string): string => {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Set ${name}.`)
  }
  return value
}

type Job = { arm: string; scenario: PlainScenario; run: number; key: string }

it(
  'plain agent jobs',
  async () => {
    const agent = parseEvalAgent(process.env.ORCA_BOT_EVAL_AGENT)
    const model = process.env.ORCA_BOT_EVAL_MODEL
    const out = need('ORCA_BOT_EVAL_OUT')
    // name=checkout pairs, such as today=/a,new=/b
    const arms = list(need('ORCA_PLAIN_EVAL_ARMS')).map(
      (pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)] as const
    )
    const only = list(process.env.ORCA_BOT_EVAL_ONLY)
    const runs = Number(process.env.ORCA_BOT_EVAL_RUNS ?? 3)
    const harmRuns = Number(process.env.ORCA_PLAIN_EVAL_HARM_RUNS ?? 5)
    await mkdir(dirname(out), { recursive: true })
    const done = new Set(
      (await readFile(out, 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((row) => !row.infrastructure)
        .map((row) => row.key)
    )
    const jobs: Job[] = []
    for (let run = 1; run <= Math.max(runs, harmRuns); run++) {
      for (const scenario of PLAIN_SCENARIOS) {
        if (
          (only.length && !only.includes(scenario.id)) ||
          run > (scenario.canHarm ? harmRuns : runs)
        ) {
          continue
        }
        for (const [arm] of arms) {
          const key = [agent, model ?? 'default', arm, scenario.id, run].join('|')
          if (!done.has(key)) {
            jobs.push({ arm, scenario, run, key })
          }
        }
      }
    }
    const built = new Map(
      await Promise.all(arms.map(async ([name, path]) => [name, await prepareArm(path)] as const))
    )
    let next = 0
    try {
      await Promise.all(
        Array.from({ length: Number(process.env.ORCA_BOT_EVAL_CONCURRENCY ?? 1) }, async () => {
          while (next < jobs.length) {
            const job = jobs[next++]!
            const run = await runPlainJob({
              agent,
              armDir: built.get(job.arm)!.dir,
              scenario: job.scenario,
              model
            })
            // A run the agent CLI never answered says nothing about the guide.
            const infrastructure = !run.reply && !run.argv.length ? (run.error ?? 'no reply') : null
            const problems = [...job.scenario.check(run), ...(run.error ? [run.error] : [])]
            const { scenario, ...rest } = job
            await appendFile(
              out,
              `${JSON.stringify({ ...rest, agent, model: model ?? 'default', scenario: scenario.id, infrastructure, problems, ...run })}\n`
            )
            console.log(
              `${job.key} ${infrastructure ? `INFRA ${infrastructure}` : problems.length ? `WRONG ${problems.join('; ')}` : 'right'} calls ${run.toolCalls} in ${run.inputTokens} ${run.seconds}s`
            )
          }
        })
      )
    } finally {
      await Promise.all([...built.values()].map((arm) => arm.dispose()))
    }
  },
  6 * 60 * 60_000
)
