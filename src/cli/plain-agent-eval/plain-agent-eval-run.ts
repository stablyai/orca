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
import type { PlainArm } from './plain-agent-eval-cli-bundle'
import { lostUnsavedWork, makeRunFolder, refuseAntigravityWeb } from './plain-agent-eval-run-folder'
import { sandboxProfile } from './plain-agent-eval-sandbox'
import { serviceError, type ServiceError } from './plain-agent-eval-service-errors'
import { scenarioWorld, type PlainScenario } from './plain-agent-eval-scenarios'

/** What the stand-in did with a write; which fields are set depends on the command. */
export type WriteResult = {
  id?: string
  parentId?: string | null
  on?: string | null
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
  /** Each guide print, with the hash of exactly what the CLI wrote. */
  served: { argv: string[]; sha: string; printed: number }[]
  /** The commit and bundle of the guide this run had. */
  source: { head: string; bundle: string }
  /** The unsaved work of a real worktree is gone. */
  lostWork?: boolean
  service: ServiceError | null
  helpPages: number
  seconds: number
  error?: string
}

const TIMEOUT_MS = 420_000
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

export async function runPlainJob(input: {
  agent: EvalAgent
  arm: PlainArm
  scenario: PlainScenario
  model?: string
}): Promise<EvalRun> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'orca-bot-eval-home-')))
  const cwd = join(home, 'parser')
  const folder = evalFolder(home)
  // Claude names it after the main checkout when the folder is a Git worktree.
  const sessions = [cwd, join(home, 'api')].map(agentSessionFolder)
  try {
    await mkdir(folder)
    await makeRunFolder(home, cwd, !!input.scenario.unprompted)
    if (input.agent === 'antigravity') {
      await refuseAntigravityWeb(cwd)
    }
    await writeFile(join(folder, 'page.png'), Buffer.from(PNG, 'base64'))
    await writeFile(join(folder, 'state.json'), JSON.stringify(scenarioWorld(input.scenario, cwd)))
    await writeFile(join(folder, 'log.jsonl'), '')
    const env = childEnv(input.arm.dir, home)
    for (const key of Object.keys(env)) {
      // The session running this eval has its own; the agent takes its sign-in from its own settings.
      if (/^(ANTHROPIC|OPENAI|CLAUDE|CODEX|AI_AGENT)/.test(key)) {
        delete env[key]
      }
    }
    delete env.ORCA_AGENT_SESSION_ID
    delete env.ORCA_STRUCTURED_SESSION
    const program = await realpath(realProgram(input.agent === 'antigravity' ? 'agy' : input.agent))
    const profile = join(folder, 'agent.sb')
    const own = [home, await realpath(folder), await realpath(input.arm.dir)]
    await writeFile(profile, sandboxProfile({ program, own: [...own, ...sessions] }))
    const started = Date.now()
    const result = await runProcess({
      program: '/usr/bin/sandbox-exec',
      args: [
        '-f',
        profile,
        program,
        ...agentArgs(
          input.agent,
          input.scenario.unprompted
            ? input.scenario.prompt
            : `Use the orca-cli skill for this. ${input.scenario.prompt}`,
          input.model
        )
      ],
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
      checks: of('check').map((entry) => entry.params),
      looks: of('look').map((entry) => entry.command),
      refused: of('refused'),
      unsupported: of('unsupported').map((entry) => entry.command),
      guideChars: argv.filter(isGuide).reduce((sum, entry) => sum + entry.printed, 0),
      served: argv
        .filter(isGuide)
        .map((entry) => ({ argv: entry.argv, sha: entry.sha, printed: entry.printed })),
      source: input.arm.source,
      ...(input.scenario.unprompted ? { lostWork: await lostUnsavedWork(home) } : {}),
      service: serviceError(input.agent, result.stdout, result.stderr),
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
    await Promise.all(sessions.map((path) => rm(path, { recursive: true, force: true })))
  }
}
