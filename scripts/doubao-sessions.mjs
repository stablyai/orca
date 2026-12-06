#!/usr/bin/env node
// Materialise Doubao session transcripts on disk so Session History can list them.
//
// Doubao keeps conversation bodies on its server: a session folder holds memory, scratch files
// and a board, but no transcript. `doubao --export <id>` is the only way to read one back, so
// this writes each session's turns beside its folder as orca-export.jsonl:
//
//   {"orcaExport":1,"sessionId":"…","title":"…","updatedAt":"…"}
//   {"query":"…","response":"…"}
//
// Run it after chatting in Doubao outside Orca, or on a schedule; re-running rewrites files whole.
//
//   node scripts/doubao-sessions.mjs [--limit N] [--concurrency N]
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

const DOUBAO = process.env.DOUBAO_BIN || 'doubao'
// Session History's scanner reads the same variable, so an override here is still scanned there.
const CLI_HOME =
  process.env.DOUBAO_CLI_HOME || join(homedir(), 'Library', 'Application Support', 'doubao_cli')
const EXPORT_FILE = 'orca-export.jsonl'

// `--concurrency abc` and a missing value both read as NaN, which used to start no worker at all.
function positiveIntArg(flag, fallback) {
  const index = process.argv.indexOf(flag)
  if (index === -1) {
    return fallback
  }
  const value = Number(process.argv[index + 1])
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${flag} needs a whole number of at least 1, got ${process.argv[index + 1]}`)
  }
  return value
}

async function listSessions(limit) {
  const args = [
    '--list',
    '--json',
    ...(Number.isFinite(limit) ? ['--limit', String(limit)] : ['--all'])
  ]
  const { stdout } = await run(DOUBAO, args, { maxBuffer: 64 * 1024 * 1024 })
  const lines = stdout.split('\n').map((line) => line.trim())
  const envelope = lines.findLast((line) => line.includes('"session_list"'))
  if (!envelope) {
    throw new Error(`no session list in ${DOUBAO} --list output`)
  }
  return JSON.parse(envelope).result.sessions ?? []
}

async function accountId() {
  const { stdout } = await run(DOUBAO, ['auth', 'status', '--verify'], { timeout: 60_000 })
  const match =
    /用户\s*ID\s*[：:]\s*(\d+)/.exec(stdout) ??
    /(?:user|account)[_ ]?id["'\s:=]+(\d+)/i.exec(stdout)
  if (!match) {
    throw new Error(`cannot read the account id from ${DOUBAO} auth status:\n${stdout}`)
  }
  return match[1]
}

function header(session) {
  return {
    orcaExport: 1,
    sessionId: session.session_id,
    title: typeof session.title === 'string' ? session.title : null,
    cwd: typeof session.cwd === 'string' ? session.cwd : null,
    updatedAt: typeof session.updated_at === 'string' ? session.updated_at : null
  }
}

async function exportSession(root, session) {
  const { stdout } = await run(DOUBAO, ['--export', session.session_id], {
    maxBuffer: 256 * 1024 * 1024,
    timeout: 120_000
  })
  const turns = JSON.parse(stdout)
  const dir = join(root, session.session_id)
  await mkdir(dir, { recursive: true })
  const rows = [header(session), ...turns].map((row) => JSON.stringify(row))
  const body = `${rows.join('\n')}\n`
  // A reader must never catch a half-written export: stage it beside the target, then rename over.
  const target = join(dir, EXPORT_FILE)
  const staged = `${target}.${randomUUID()}`
  try {
    await writeFile(staged, body, { mode: 0o600 })
    await rename(staged, target)
  } catch (error) {
    await unlink(staged).catch(() => undefined)
    throw error
  }
  return Buffer.byteLength(body)
}

async function main() {
  const account = await accountId()
  const sessions = await listSessions(positiveIntArg('--limit', undefined))
  const root = join(CLI_HOME, 'agent_mode', account, 'workspace', '.sessions')
  const concurrency = positiveIntArg('--concurrency', 3)
  const failures = []
  let written = 0
  let bytes = 0

  const queue = [...sessions]
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const session = queue.shift()
        if (!session) {
          return
        }
        try {
          bytes += await exportSession(root, session)
          written += 1
        } catch (error) {
          failures.push([session.session_id, String(error.message).slice(0, 120)])
        }
      }
    })
  )

  console.log(`${written}/${sessions.length} sessions exported (${bytes} bytes) into ${root}`)
  for (const [sessionId, reason] of failures.slice(0, 10)) {
    console.error(`failed ${sessionId}: ${reason}`)
  }
  if (failures.length > 0) {
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
