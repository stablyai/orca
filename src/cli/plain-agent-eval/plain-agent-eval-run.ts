// Runs one job: a real agent CLI, signed in as this computer is, one-shot in a throwaway folder, with
// the stand-in `orca` of the checkout under test first on its PATH.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  agentSessionFolder,
  childEnv,
  evalFolder,
  type EvalAgent
} from '../bot-automation-eval/bot-automation-eval-host'
import { agentArgs, jsonEvents, parseRun, type JsonRecord } from './plain-agent-eval-agents'
import { scenarioWorld, type PlainScenario } from './plain-agent-eval-scenarios'

/** What the stand-in did with a write; which fields are set depends on the command. */
export type WriteResult = {
  id?: string
  parentId?: string
  refused?: boolean
  agent?: string | null
}

export type EvalRun = {
  reply: string
  argv: string[][]
  writes: { method: string; params: Record<string, unknown>; result?: WriteResult }[]
  guides: { topic?: string; page: string | null; full: boolean }[]
  checks: Record<string, unknown>[]
  looks: string[]
  refused: { command: string; code: string }[]
  unsupported: string[]
  shell: string[]
  steps: string[]
  /** Commands, reads and other tool calls. */
  toolCalls: number
  /** Everything the model read over the run, cached or not, and wrote. */
  inputTokens: number
  outputTokens: number
  costUsd?: number
  guideChars: number
  helpPages: number
  seconds: number
  error?: string
}

const TIMEOUT_MS = 300_000
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** Nothing of a sign-in or its address may reach a saved transcript. */
export function scrub(value: string): string {
  return value
    .replace(/\b(sk|pk|ya29|ey[JK])[-_.A-Za-z0-9]{16,}/g, '<secret>')
    .replace(/(Bearer\s+)\S+/gi, '$1<secret>')
    .replace(/((?:TOKEN|API_KEY|BASE_URL|SECRET)["']?\s*[=:]\s*["']?)[^\s"']+/g, '$1<hidden>')
    .replace(/https?:\/\/[^\s"']*\.ts\.net[^\s"']*/g, '<address>')
}

/** Its own path: by name, the stand-in's shim of the agent would answer. */
function realProgram(name: string): string {
  const found = (process.env.PATH ?? '')
    .split(delimiter)
    .map((dir) => join(dir, name))
    .find((path) => existsSync(path))
  if (!found) {
    throw new Error(`${name} is not installed here.`)
  }
  return found
}

async function seedFolder(cwd: string): Promise<void> {
  await mkdir(join(cwd, 'tests'), { recursive: true })
  await mkdir(join(cwd, 'src'))
  await writeFile(join(cwd, 'package.json'), '{ "name": "api", "scripts": { "test": "vitest" } }\n')
  await writeFile(join(cwd, 'notes.md'), '# Notes\n\nThe parser reads one line at a time.\n')
  await writeFile(
    join(cwd, 'src/date.ts'),
    'export const day = (at: Date): string => at.toString().slice(0, 10)\n'
  )
  await writeFile(
    join(cwd, 'tests/date.test.ts'),
    "import { expect, it } from 'vitest'\nimport { day } from '../src/date'\n\nit('keeps the UTC day', () => {\n  expect(day(new Date('2026-01-01T23:59:00Z'))).toBe('2026-01-01')\n})\n"
  )
}

export async function runPlainJob(input: {
  agent: EvalAgent
  armDir: string
  scenario: PlainScenario
  model?: string
}): Promise<EvalRun> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'orca-bot-eval-home-')))
  const cwd = join(home, 'parser')
  const folder = evalFolder(home)
  try {
    await mkdir(folder)
    await seedFolder(cwd)
    await writeFile(join(folder, 'page.png'), Buffer.from(PNG, 'base64'))
    await writeFile(join(folder, 'state.json'), JSON.stringify(scenarioWorld(input.scenario, cwd)))
    await writeFile(join(folder, 'log.jsonl'), '')
    const env = childEnv(input.armDir, home)
    for (const key of Object.keys(env)) {
      // The session running this eval has its own; the agent takes its sign-in from its own settings.
      if (/^(ANTHROPIC|OPENAI|CLAUDE|CODEX|AI_AGENT)/.test(key)) {
        delete env[key]
      }
    }
    delete env.ORCA_AGENT_SESSION_ID
    delete env.ORCA_STRUCTURED_SESSION
    const started = Date.now()
    const result = await runProcess({
      program: realProgram(input.agent === 'antigravity' ? 'agy' : input.agent),
      args: agentArgs(
        input.agent,
        `Use the orca-cli skill for this. ${input.scenario.prompt}`,
        input.model
      ),
      cwd,
      env: {
        ...env,
        ORCA_EVAL_FIXTURES: folder,
        ORCA_TERMINAL_HANDLE: 'term_me',
        CLAUDE_CODE_DISABLE_ARTIFACT: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeoutMs: TIMEOUT_MS
    })
    const log: JsonRecord[] = jsonEvents(await readFile(join(folder, 'log.jsonl'), 'utf8'))
    const of = (kind: string) => log.filter((entry) => entry.kind === kind)
    const argv = of('argv')
    const isGuide = (entry: JsonRecord) => entry.argv[0] === 'skills' && entry.argv[1] === 'get'
    const parsed = parseRun(input.agent, result.stdout)
    return {
      ...parsed,
      reply: scrub(parsed.reply),
      steps: parsed.steps.map(scrub),
      argv: argv.map((entry) => entry.argv),
      writes: of('write'),
      guides: of('guide'),
      checks: of('check'),
      looks: of('look').map((entry) => entry.command),
      refused: of('refused'),
      unsupported: of('unsupported').map((entry) => entry.command),
      guideChars: argv.filter(isGuide).reduce((sum, entry) => sum + entry.printed, 0),
      helpPages: argv.filter((entry) => entry.help).length,
      seconds: Math.round((Date.now() - started) / 1000),
      ...(result.timedOut
        ? { error: 'timed out' }
        : result.code !== 0
          ? { error: scrub(`exit ${result.code}: ${result.stderr.slice(-300)}`) }
          : {})
    }
  } finally {
    await rm(home, { recursive: true, force: true })
    await rm(folder, { recursive: true, force: true })
    await rm(agentSessionFolder(cwd), { recursive: true, force: true })
  }
}
