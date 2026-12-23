// Exercise the real CLIs in a disposable room. Never accept arbitrary team prompts.
const { randomUUID } = require('node:crypto')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { serve } = require('@hono/node-server')
const { Pool } = require('pg')
const { runProcess } = require('../../../../src/packages/process-host/src/run-process.ts')
const { prompt } = require('../../../../src/main/team/prompt.ts')
const { callTeam } = require('../../../../src/main/team/client.ts')
const { serveJobs, postReceipt } = require('../../../../src/main/team/worker.ts')
const { verify } = require('./verify-live.cjs')

const commands = {
  codex: [
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '-c',
    'project_doc_max_bytes=0',
    '--json',
    '-'
  ],
  claude: [
    '-p',
    '--no-session-persistence',
    '--tools',
    '',
    '--strict-mcp-config',
    '--permission-mode',
    'dontAsk',
    '--output-format',
    'json'
  ]
}

function parseResult(provider, result) {
  const failed = (reason) => ({ status: 'failed', reason })
  if (result.timedOut) return failed('CLI_TIMEOUT')
  const diagnostic = result.stdout + '\n' + result.stderr
  if (
    /not logged in|please run (?:claude auth login|\/login)|login required|authentication required|unauthorized|invalid api key/i.test(
      diagnostic
    )
  )
    return failed('LOGIN_REQUIRED')
  if (result.code !== 0 || result.outputTruncated) return failed('CLI_ERROR')
  try {
    let text
    if (provider === 'codex') {
      const events = result.stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line))
      if (
        !events.some((e) => e.type === 'turn.completed') ||
        events.some((e) => e.type === 'turn.failed')
      )
        return failed('CODEX_TURN_FAILED')
      text = events
        .filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message')
        .at(-1)?.item.text
    } else {
      const reply = JSON.parse(result.stdout)
      if (reply.is_error || reply.subtype !== 'success') return failed('CLAUDE_TURN_FAILED')
      text = reply.result
    }
    if (typeof text === 'string' && /^ORCA_OK_[0-9A-F]{12}$/.test(text.trim())) {
      return { status: 'succeeded', text: text.trim() }
    }
    return failed('UNEXPECTED_REPLY')
  } catch {
    return failed('UNREADABLE_CLI_OUTPUT')
  }
}

async function invoke(provider, job, signal) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^(TEAM_|ORCA_TEAM_|PG|DATABASE_URL)/i.test(key) ||
      (provider === 'codex' ? /^(CLAUDE|ANTHROPIC)/i : /^(CODEX|OPENAI)/i).test(key)
    ) {
      delete env[key]
    }
  }
  const cwd = await mkdtemp(join(tmpdir(), 'orca-live-'))
  try {
    const result = await runProcess({
      program: provider,
      args: commands[provider],
      cwd,
      env,
      signal,
      input: prompt(job) + '\n',
      timeoutMs: 150000,
      maxOutputBytes: 1024 * 1024,
      killOnOutputLimit: true
    })
    return parseResult(provider, result)
  } catch (error) {
    return {
      status: 'failed',
      reason: error.code === 'ENOENT' ? 'CLI_NOT_INSTALLED' : 'CLI_START_FAILED'
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

function listen(app, port) {
  return new Promise((resolve, reject) => {
    const server = serve({ hostname: '127.0.0.1', port, fetch: app.fetch }, () => resolve(server))
    server.once('error', reject)
  })
}

async function main() {
  const connectionString = process.env.TEAM_TEST_DATABASE_URL
  if (!connectionString || connectionString === process.env.TEAM_DATABASE_URL)
    throw new Error('Set TEAM_TEST_DATABASE_URL to a new disposable PostgreSQL database.')
  const { desktop, internal } = await import('../src/api.ts')
  const { initialize } = await import('../src/db.ts')
  const url = 'http://127.0.0.1:8787'
  const owner = { url, memberId: randomUUID() }
  const peer = { url, memberId: randomUUID() }
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000
  })
  const servers = []
  const controller = new AbortController()
  const bots = Object.keys(commands).map((provider) => ({
    provider,
    localBotId: provider,
    displayName: provider
  }))
  const dispatched = new Set()
  let scenario
  let worker
  try {
    await initialize(
      pool,
      [
        { actorId: owner.memberId, displayName: 'Test A', maintainer: true },
        { actorId: peer.memberId, displayName: 'Test B' }
      ],
      { freshOnly: true }
    )
    servers.push(await listen(desktop(pool), 8787))
    servers.push(await listen(internal(pool), 8788))
    worker = serveJobs(
      {
        hostId: randomUUID(),
        list: () => bots,
        async execute(job, signal, progress) {
          const provider = job.localBotId
          const previous = job.context[0]
          if (
            !scenario ||
            job.run.roomId !== scenario.roomId ||
            dispatched.has(provider) ||
            job.trigger.authorId !== peer.memberId ||
            job.trigger.authorName !== 'Test B' ||
            job.trigger.clientMessageId !== scenario.post.clientMessageId ||
            job.trigger.text !== scenario.post.text ||
            job.context.length !== 1 ||
            previous.authorId !== owner.memberId ||
            previous.authorName !== 'Test A' ||
            previous.text !== scenario.context.text
          ) {
            throw new Error('Unexpected test input')
          }
          dispatched.add(provider)
          await progress('running')
          const answer = await invoke(provider, job, signal)
          await postReceipt(job.run.runId, {
            ...answer,
            resultId: randomUUID(),
            leaseId: job.leaseId
          })
        }
      },
      controller.signal
    )

    for (let i = 0; i < 60; i++) {
      const { agents } = await callTeam(owner, 'directory', null)
      if (agents.length === 2) {
        for (const agent of agents) {
          await callTeam(owner, 'publish', {
            key: randomUUID(),
            agentId: agent.actorId,
            published: true,
            expectedRevision: agent.revision
          })
        }
        break
      }
      await delay(100)
    }
    await verify({
      owner,
      peer,
      beforeSend: (input) => {
        scenario = input
      }
    })
  } finally {
    controller.abort()
    await worker
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
