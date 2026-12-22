#!/usr/bin/env node
// Times computer use through this checkout's dev build: the single-command path against step batches.
//
//   node measure-computer-batch.mjs transport [--runs 20]
//       No screen needed. Times the fixed cost per call: a CLI process per action against one MCP process.
//   node measure-computer-batch.mjs app --app TextEdit [--runs 20] [--act]
//       Needs an unlocked Mac, Accessibility granted to the dev "Orca Computer Use" helper, the app open,
//       and "Fast computer use" on. Read-only unless --act, which types into the app's focused field.
//       --window-id <id> --expect-title <text> pin the target: before every typing call the app must have
//       exactly that one window, or the run ends. --no-image skips the screenshot rows (no Screen Recording).
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { resolveDevCliUserDataPath } from '../../development/instance-isolation/dev-instance-isolation.mjs'

const repoRoot = path.resolve(import.meta.dirname, '../../../..')
const cliEntry = path.join(repoRoot, 'out', 'cli', 'index.js')
const [mode, ...rest] = process.argv.slice(2)
const flag = (name) => {
  const index = rest.indexOf(`--${name}`)
  return index === -1 ? undefined : (rest[index + 1] ?? '')
}
const runs = Number(flag('runs') ?? 20)
const app = flag('app')
const act = rest.includes('--act')
const noImage = rest.includes('--no-image')
const windowId = flag('window-id') === undefined ? undefined : Number(flag('window-id'))
const expectTitle = flag('expect-title')

if (!existsSync(cliEntry)) {
  console.error("CLI not built. Run 'pnpm build:cli' first.")
  process.exit(1)
}
// Why: only this checkout's dev profile; a session's own Orca variables would aim at the installed app.
const env = {
  HOME: process.env.HOME,
  USER: process.env.USER,
  TMPDIR: process.env.TMPDIR,
  LANG: 'en_US.UTF-8',
  PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
  ORCA_USER_DATA_PATH: resolveDevCliUserDataPath({ repoRoot, env: {} })
}

function summary(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  return { median: at(0.5), p90: at(0.9), min: sorted[0], max: sorted.at(-1) }
}

const rows = []
function report(label, samples, note = '') {
  if (samples.length === 0) {
    rows.push(`| ${label} | - | - | - | 0 | ${note} |`)
    return
  }
  const { median, p90, min } = summary(samples)
  rows.push(
    `| ${label} | ${median.toFixed(1)} | ${p90.toFixed(1)} | ${min.toFixed(1)} | ${samples.length} | ${note} |`
  )
}

function cli(args) {
  const started = performance.now()
  const result = spawnSync(process.execPath, [cliEntry, ...args, '--json'], {
    env,
    encoding: 'utf8'
  })
  const ms = performance.now() - started
  let json = null
  try {
    json = JSON.parse(result.stdout)
  } catch {
    // Not JSON: the caller reports the failure.
  }
  return { ms, json, stderr: result.stderr }
}

// Why: typed text goes to the app's focused field, so another open document could receive it.
function requireOnlyTargetWindow() {
  if (windowId === undefined) {
    return
  }
  const windows = cli(['computer', 'list-windows', '--app', app]).json?.result?.windows
  const only = windows?.length === 1 ? windows[0] : null
  if (!only || only.id !== windowId || (expectTitle && !only.title.includes(expectTitle))) {
    console.error(
      `Stopped before typing: ${app} must have only window ${windowId} (${expectTitle ?? 'any title'}) open, found ${JSON.stringify((windows ?? []).map((window) => `${window.id}: ${window.title}`))}.`
    )
    printRows()
    process.exit(2)
  }
}

function timeCli(label, args, note, before) {
  const samples = []
  let failure = ''
  for (let run = 0; run < runs + 2; run++) {
    before?.()
    const { ms, json } = cli(args)
    if (json?.ok !== true) {
      failure = json?.error?.code ?? 'failed'
    }
    // The first two runs warm the helper and file caches.
    if (run >= 2) {
      samples.push(ms)
    }
  }
  report(label, samples, failure ? `every call ended in ${failure}; ${note ?? ''}` : (note ?? ''))
}

class McpClient {
  constructor() {
    this.child = spawn(process.execPath, [cliEntry, 'computer', 'mcp'], {
      env,
      stdio: ['pipe', 'pipe', 'inherit']
    })
    this.waiting = new Map()
    this.nextId = 1
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      const message = JSON.parse(line)
      this.waiting.get(message.id)?.(message)
      this.waiting.delete(message.id)
    })
  }

  request(method, params) {
    const id = this.nextId++
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    }).then((message) => ({ ...message, requestId: id }))
  }

  notify(method, params) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  async start() {
    const started = performance.now()
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'measure-computer-batch', version: '1' }
    })
    this.notify('notifications/initialized')
    return performance.now() - started
  }

  async tool(name, args) {
    const started = performance.now()
    const reply = await this.request('tools/call', { name, arguments: args })
    const text = reply.result?.content?.[0]?.text ?? ''
    return { ms: performance.now() - started, text, isError: reply.result?.isError === true, reply }
  }

  close() {
    this.child.stdin.end()
  }
}

function printRows() {
  console.log('| Measurement | median ms | p90 ms | min ms | n | note |')
  console.log('| --- | --- | --- | --- | --- | --- |')
  console.log(rows.join('\n'))
}

function timingOf(text, name) {
  const match = text.match(new RegExp(`${name} (\\d+) ms`))
  return match ? Number(match[1]) : null
}

async function timeTool(mcp, label, name, args, { note = '', collect, before } = {}) {
  const samples = []
  let last = ''
  for (let run = 0; run < runs + 2; run++) {
    before?.()
    const { ms, text, isError } = await mcp.tool(name, args)
    last = isError ? text.split('\n')[0] : ''
    if (run >= 2) {
      samples.push(ms)
      collect?.(text)
    }
  }
  report(label, samples, last ? `every call ended in: ${last.slice(0, 80)}; ${note}` : note)
}

async function transport() {
  timeCli(
    'One CLI process per call (`computer capabilities`)',
    ['computer', 'capabilities'],
    'process start, runtime RPC, sidecar; no accessibility work'
  )
  const mcp = new McpClient()
  rows.push(
    `| MCP server start to initialized | ${(await mcp.start()).toFixed(1)} | - | - | 1 | paid once per agent session |`
  )
  await timeTool(
    mcp,
    'One call through the open MCP server',
    'computer_observe',
    { app: '__orca_no_such_app__' },
    { note: 'MCP, runtime RPC, sidecar and helper round trip; no accessibility work' }
  )
  mcp.close()
}

async function appMode() {
  if (!app) {
    console.error('Pass --app <name>, for example --app TextEdit with an empty document open.')
    process.exit(1)
  }
  const target = [
    '--app',
    app,
    ...(windowId === undefined ? [] : ['--window-id', String(windowId)])
  ]
  const pinned = windowId === undefined ? { app } : { app, window_id: windowId }
  timeCli('get-app-state, CLI, no screenshot', [
    'computer',
    'get-app-state',
    ...target,
    '--no-screenshot'
  ])
  if (!noImage) {
    timeCli('get-app-state, CLI, default screenshot', ['computer', 'get-app-state', ...target])
  }
  const mcp = new McpClient()
  await mcp.start()
  const treeChars = []
  const helperRead = []
  await timeTool(mcp, 'computer_observe, tree only', 'computer_observe', pinned, {
    collect: (text) => treeChars.push(text.length)
  })
  await timeTool(
    mcp,
    'computer_batch, observe step (helper time shown below)',
    'computer_batch',
    {
      ...pinned,
      steps: [{ do: 'observe' }],
      after: { tree: 'full' }
    },
    { collect: (text) => helperRead.push(timingOf(text, 'helper') ?? 0) }
  )
  report('  helper time for one tree read', helperRead, 'from the helper, so the rest is transport')
  if (!noImage) {
    await timeTool(mcp, 'computer_observe, tree and screenshot (JPEG, 1280)', 'computer_observe', {
      ...pinned,
      image: true
    })
  }
  report('Tree size in characters', treeChars, 'characters, not ms')
  if (act) {
    timeCli(
      'One `type-text` through the CLI',
      ['computer', 'type-text', ...target, '--text', 'a', '--no-screenshot'],
      'x5 for five actions, plus a model turn each',
      requireOnlyTargetWindow
    )
    const settle = []
    const steps = []
    const diff = []
    await timeTool(
      mcp,
      'computer_batch with five `type` steps',
      'computer_batch',
      {
        ...pinned,
        steps: Array.from({ length: 5 }, () => ({ do: 'type', text: 'a' }))
      },
      {
        before: requireOnlyTargetWindow,
        collect: (text) => {
          settle.push(timingOf(text, 'settle') ?? 0)
          steps.push(timingOf(text, 'steps') ?? 0)
          diff.push(text.length)
        }
      }
    )
    report('  five steps, helper time', steps)
    report('  settle wait after the batch', settle)
    report('  batch reply size in characters', diff, 'characters, not ms')
    // Stop latency: a wait that cannot succeed, stopped after 200 ms.
    const stops = []
    for (let run = 0; run < Math.min(runs, 10); run++) {
      const call = mcp.tool('computer_batch', {
        ...pinned,
        steps: [{ do: 'wait', until: { text: '__never_shown__' }, timeoutMs: 10000 }]
      })
      await new Promise((resolve) => setTimeout(resolve, 200))
      const stopped = performance.now()
      mcp.notify('notifications/cancelled', { requestId: mcp.nextId - 1 })
      await call
      stops.push(performance.now() - stopped)
    }
    report('Stop sent to batch returned', stops, 'target: under 100 ms')
  }
  mcp.close()
}

if (mode === 'transport') {
  await transport()
} else if (mode === 'app') {
  await appMode()
} else {
  console.error(
    'Usage: measure-computer-batch.mjs transport | app --app <name> [--runs N] [--act] [--no-image] [--window-id N --expect-title T]'
  )
  process.exit(1)
}
printRows()
