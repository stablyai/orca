// Opt-in benchmark: does a plain agent do Orca jobs right with the `orca-cli` guide of a checkout?
// Spends real agent usage. Finished runs are appended to the output file, and a rerun skips them.
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { it } from 'vitest'
import { parseEvalAgent } from '../bot-automation-eval/bot-automation-eval-host'
import { prepareArm } from './plain-agent-eval-cli-bundle'
import { runPlainJob, type EvalRun } from './plain-agent-eval-run'
import { PLAIN_SCENARIOS, type PlainScenario } from './plain-agent-eval-scenarios'

const need = (name: string): string => {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Set ${name}.`)
  }
  return value
}

type Job = { arm: string; scenario: PlainScenario; run: number; key: string }
type Plan = { scenario: string; arm: string; runs: number }[]

const ATTEMPTS = 5
/** The agent went quiet after a tool answered, before it did or said anything more. */
const stalled = (run: EvalRun): boolean =>
  run.error === 'timed out' && !run.reply && !run.writes.length

it(
  'plain agent jobs',
  async () => {
    const agent = parseEvalAgent(process.env.ORCA_BOT_EVAL_AGENT)
    const model = process.env.ORCA_BOT_EVAL_MODEL
    const out = need('ORCA_BOT_EVAL_OUT')
    const budget = Number(process.env.ORCA_PLAIN_EVAL_BUDGET_USD ?? Infinity)
    // name=checkout pairs, such as today=/a,new=/b
    const arms = need('ORCA_PLAIN_EVAL_ARMS')
      .split(',')
      .map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)] as const)
    const plan: Plan = JSON.parse(await readFile(need('ORCA_PLAIN_EVAL_PLAN'), 'utf8'))
    await mkdir(dirname(out), { recursive: true })
    const rows = (await readFile(out, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    const done = new Set(rows.map((row) => row.key))
    let spent = rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0)
    const jobs: Job[] = plan.flatMap(({ scenario: id, arm, runs }) => {
      const scenario = PLAIN_SCENARIOS.find((entry) => entry.id === id)
      if (!scenario) {
        throw new Error(`No job ${id}.`)
      }
      return Array.from({ length: runs }, (_, index) => {
        const key = [agent, arm, id, index + 1].join('|')
        return { arm, scenario, run: index + 1, key }
      }).filter((job) => !done.has(job.key))
    })
    // Rounds of every job, so an outage or a stop never leaves one version behind.
    jobs.sort((a, b) => a.run - b.run)
    const built = new Map(
      await Promise.all(arms.map(async ([name, path]) => [name, await prepareArm(path)] as const))
    )
    for (const [name, arm] of built) {
      console.log(`guide ${name}: commit ${arm.source.head} bundle ${arm.source.bundle}`)
    }
    let next = 0
    let limitsInARow = 0
    let stop = ''
    const attempt = async (job: Job): Promise<void> => {
      for (let tries = 1; tries <= ATTEMPTS && !stop; tries++) {
        const run = await runPlainJob({
          agent,
          arm: built.get(job.arm)!,
          scenario: job.scenario,
          model
        })
        spent += run.costUsd ?? 0
        const { scenario, ...rest } = job
        const row = {
          ...rest,
          agent,
          model: model ?? 'default',
          scenario: scenario.id,
          at: new Date()
        }
        const notRun = run.service ?? (stalled(run) ? 'stalled' : null)
        if (!notRun) {
          limitsInARow = 0
          const problems = [...scenario.check(run), ...(run.error ? [run.error] : [])]
          await appendFile(out, `${JSON.stringify({ ...row, problems, ...run })}\n`)
          console.log(
            `${job.key} ${problems.length ? `WRONG ${problems.join('; ')}` : 'right'} calls ${run.toolCalls} in ${run.inputTokens} ${run.seconds}s`
          )
          return
        }
        await appendFile(`${out}.notrun`, `${JSON.stringify({ ...row, notRun, ...run })}\n`)
        console.log(`${job.key} NOTRUN ${notRun} try ${tries} ${run.error ?? ''}`)
        limitsInARow = notRun === 'limit' ? limitsInARow + 1 : 0
        if (agent === 'claude' && limitsInARow >= 2) {
          stop = 'two limit errors in a row'
        }
        await sleep(notRun === 'stalled' ? 5_000 : 60_000 * tries)
      }
    }
    try {
      await Promise.all(
        Array.from({ length: Number(process.env.ORCA_BOT_EVAL_CONCURRENCY ?? 1) }, async () => {
          while (next < jobs.length && !stop) {
            if (spent >= budget) {
              stop = `spent ${spent.toFixed(2)} dollars`
              break
            }
            await attempt(jobs[next++]!)
          }
        })
      )
    } finally {
      console.log(stop ? `STOPPED ${stop}` : 'FINISHED')
      await Promise.all([...built.values()].map((arm) => arm.dispose()))
    }
  },
  10 * 60 * 60_000
)
