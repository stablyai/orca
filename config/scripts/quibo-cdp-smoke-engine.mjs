#!/usr/bin/env node
// Fake org engine with synthetic tickets, and a throwaway profile pointing at it, for the CDP smoke.
// Usage: node config/scripts/quibo-cdp-smoke-engine.mjs --profile <dir> [--port 47811]
//   [--machines 2 | --notion]
// --machines 2 also starts a second fake paired computer and saves its pairing in the profile.
// --notion starts that computer with a Notion-backed org instead: the app reads Notion through the
// computer, not the org engine. No Notion API calls and no token.
// It prints the command that starts the dev build against that profile.
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { WebSocketServer } from 'ws'
import { startSmokeComputer } from './quibo-cdp-smoke-computer.mjs'

export const SMOKE_ENGINE_TOKEN = 'smoke-token'
// The engine's newest migration this fake knows about.
const SCHEMA_VERSION = 43

export function buildSmokeEngineData(now = Date.now()) {
  const ago = (min) => new Date(now - min * 60_000).toISOString()
  const ticket = (number, title, status, minutesAgo, reason = null) => ({
    id: `t${number}`,
    number,
    title,
    body: `Synthetic smoke ticket ${number}.`,
    status,
    reason,
    workflowName: 'build',
    updatedAt: ago(minutesAgo)
  })
  return {
    'tickets.list': [
      ticket(101, 'Add retry budget to the sync worker', 'running', 2),
      ticket(102, 'Polish onboarding empty states', 'running', 6),
      ticket(103, 'Ship billing export as CSV', 'needs-approval', 12, 'PR ready for review'),
      ticket(104, 'Rotate staging API keys', 'needs-owner', 30, 'Needs an owner decision'),
      ticket(105, 'Document the release checklist', 'open', 45),
      ticket(106, 'Fix flaky date picker test', 'done', 90)
    ],
    'approvals.list': [
      {
        id: 'a1',
        ticketId: 't103',
        kind: 'merge',
        summary: 'Merge PR #42 into main',
        decision: 'pending',
        createdAt: ago(10)
      }
    ],
    'claims.list': [
      {
        ticketId: 't101',
        machineId: 'm1',
        role: 'Builder',
        claimedAt: ago(3),
        expiresAt: ago(-20)
      },
      {
        ticketId: 't102',
        machineId: 'm2',
        role: 'Reviewer',
        claimedAt: ago(7),
        expiresAt: ago(-15)
      }
    ],
    'machines.list': [
      { id: 'm1', name: 'build-box-1', runAgents: true, maxConcurrent: 3, lastSeenAt: ago(0) },
      { id: 'm2', name: 'build-box-2', runAgents: true, lastSeenAt: ago(0) },
      { id: 'm3', name: 'old-laptop', runAgents: false, lastSeenAt: ago(600) }
    ],
    'workflows.list': [
      {
        name: 'build',
        steps: [
          { name: 'Spec', kind: 'agent', needsApproval: false },
          { name: 'Build', kind: 'agent', needsApproval: false },
          { name: 'Test', kind: 'agent', needsApproval: false, returnsTo: 'Build', verdict: true },
          { name: 'Merge', kind: 'person', needsApproval: true, passesOn: 'merge' }
        ]
      }
    ],
    'members.projects': [
      { id: 'p1', name: 'acme-web' },
      // A test may put acme-api on this computer, so its terminals belong to Acme Robotics.
      process.env.QUIBO_SMOKE_ACME_API_PATH
        ? { id: 'p2', name: 'acme-api', repo: process.env.QUIBO_SMOKE_ACME_API_PATH }
        : { id: 'p2', name: 'acme-api' }
    ],
    'members.list': [
      { id: 'u1', name: 'Ada Sample', role: 'owner' },
      { id: 'u2', name: 'build-box-1', role: 'worker' }
    ]
  }
}

function addTicket(state, { title, body = '' }, more = {}) {
  const number = 107 + state.created.length
  const created = {
    id: `t${number}`,
    number,
    title,
    body,
    status: 'open',
    reason: null,
    workflowName: 'build',
    awaitingLaunch: !state.autoStart,
    lastRun: null,
    updatedAt: new Date().toISOString(),
    ...more
  }
  state.created.push(created)
  return created
}

const ACTIONS = {
  'tickets.history': (state, [ticketId]) => stepHistory(state, ticketId),
  'tickets.comments': (state, [ticketId]) =>
    state.comments.filter((comment) => comment.ticketId === ticketId),
  'tickets.comment': (state, [ticketId, body]) => {
    const comment = {
      id: `c${state.comments.length}`,
      ticketId,
      body,
      createdAt: new Date().toISOString()
    }
    state.comments.push(comment)
    return comment
  },
  'autoStart.get': (state) => ({ enabled: state.autoStart }),
  'autoStart.set': (state, [enabled]) => {
    state.autoStart = enabled
    return { enabled }
  },
  'tickets.create': (state, [ticket]) => addTicket(state, ticket),
  'tickets.createInternal': (state, [ticket]) =>
    addTicket(state, ticket, { internal: true, assignedTo: ticket.assignedTo }),
  'dispatcher.launch': (state, [ticketId]) => {
    // A new ticket's first launch finds agents switched off; the next one starts it.
    const created = state.created.some((ticket) => ticket.id === ticketId)
    if (created && !state.tickets.has(ticketId)) {
      const reason = 'Run agents is off on build-box-1'
      state.tickets.set(ticketId, { status: 'waiting', reason, awaitingLaunch: false })
      return `Not started yet: ${reason}`
    }
    state.tickets.set(ticketId, { status: 'running', reason: null, awaitingLaunch: false })
  },
  'tickets.get': (state, [ticketId]) => ({
    version: 1,
    ...readSmokeEngineData(state)['tickets.list'].find(({ id }) => id === ticketId)
  }),
  'tickets.update': (state, [ticketId, , changes]) => {
    state.tickets.set(ticketId, { ...state.tickets.get(ticketId), ...changes })
  },
  'recovery.cancel': (state, [ticketId]) => {
    state.tickets.set(ticketId, { status: 'cancelled', reason: 'Cancelled', awaitingLaunch: false })
  },
  'members.add': (state, [name, role]) => {
    const member = { id: `m${state.members.length + 10}`, kind: 'human', name, role }
    state.members.push(member)
    return member
  },
  'members.createLogin': (_state, [memberId]) => ({
    login: `quibo_smoke_${memberId}`,
    password: 'smoke-code'
  }),
  // The real engine reopens an approved ticket that no live run holds.
  'approvals.decide': (state, [approvalId, decision]) => {
    const approval = buildSmokeEngineData()['approvals.list'].find((a) => a.id === approvalId)
    if (!approval) {
      return
    }
    state.approvals.set(approvalId, { decision })
    state.tickets.set(
      approval.ticketId,
      decision === 'approved'
        ? { status: 'open', reason: null }
        : { status: 'needs-owner', reason: `${approval.kind} was rejected` }
    )
  }
}

// Every other action is a change that the live events announce.
const READS = new Set(['tickets.get', 'tickets.history', 'tickets.comments', 'autoStart.get'])

function readSmokeEngineData(state) {
  const data = buildSmokeEngineData()
  const patch = (records, changes) => records.map((r) => ({ ...r, ...changes.get(r.id) }))
  return {
    ...data,
    'members.list': [...data['members.list'], ...state.members],
    'tickets.list': patch([...data['tickets.list'], ...state.created], state.tickets),
    'approvals.list': patch(data['approvals.list'], state.approvals)
  }
}

// The step each ticket reached; one launched here starts at the first.
const REACHED = { t101: 'Build', t102: 'Test', t103: 'Merge', t104: 'Build', t106: null }

function stepHistory(state, ticketId) {
  if (!(ticketId in REACHED) && state.tickets.get(ticketId)?.status !== 'running') {
    return []
  }
  const step = ticketId in REACHED ? REACHED[ticketId] : 'Spec'
  const text = step ? `Reached step ${step}` : 'Every step is finished'
  const createdAt = new Date(Date.now() - 5 * 60_000).toISOString()
  return [{ type: 'step.reached', data: { text, step }, createdAt }]
}

export function startSmokeEngine(port) {
  const state = {
    tickets: new Map(),
    approvals: new Map(),
    created: [],
    comments: [
      {
        id: 'question',
        ticketId: 't104',
        body: 'Which **staging key** should I use?',
        createdAt: new Date().toISOString()
      }
    ],
    members: [],
    autoStart: false
  }
  const server = createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.headers.authorization !== `Bearer ${SMOKE_ENGINE_TOKEN}`) {
      return send(401, { error: { message: 'unauthorized' } })
    }
    if (req.method === 'GET' && req.url === '/connect') {
      const actor = { kind: 'person', role: 'owner', name: 'Smoke', machineId: 'm3' }
      return send(200, { protocol: 1, schemaVersion: SCHEMA_VERSION, actor })
    }
    if (req.method === 'POST' && req.url === '/rpc') {
      let raw = ''
      req.on('data', (chunk) => (raw += chunk))
      req.on('end', () => {
        const { method, args = [] } = JSON.parse(raw || '{}')
        const done = ACTIONS[method]?.(state, args)
        const data = readSmokeEngineData(state)
        if (method in ACTIONS && !READS.has(method)) {
          live.clients.forEach((client) => client.send(JSON.stringify({ type: 'event' })))
        }
        send(200, { result: method in data ? data[method] : (done ?? { ok: true }) })
      })
      return
    }
    send(404, { error: { message: 'not found' } })
  })
  const live = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/events' || req.headers.authorization !== `Bearer ${SMOKE_ENGINE_TOKEN}`) {
      return socket.destroy()
    }
    live.handleUpgrade(req, socket, head, (client) => {
      client.send(JSON.stringify({ type: 'ready', sequence: 0 }))
      const ping = setInterval(() => client.ping(), 5_000)
      client.on('close', () => clearInterval(ping))
    })
  })
  server.on('close', () => live.clients.forEach((client) => client.terminate()))
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)))
}

// Why: ~/.orca credentials live outside userData, so without its own HOME the smoke reads the
// developer's real Notion token and waits 30 s on a keychain prompt.
export function smokeLaunchEnv(profileDir) {
  mkdirSync(join(profileDir, 'home'), { recursive: true, mode: 0o700 })
  const profile = realpathSync.native(profileDir)
  const home = join(profile, 'home')
  return {
    HOME: home,
    USERPROFILE: home,
    ORCA_DEV_USER_DATA_PATH: profile,
    // macOS ignores HOME for the home folder, so ~/.orca would be the developer's own.
    ORCA_E2E_USER_DATA_DIR: profile,
    ORCA_BACKGROUND_LAUNCH: '1',
    QUIBO_SMOKE_DISPLAY: '1',
    COREPACK_HOME: process.env.COREPACK_HOME ?? join(homedir(), '.cache', 'node', 'corepack')
  }
}

export const SMOKE_LAUNCH_COMMAND =
  'pnpm dev:background -- -- --use-mock-keychain --password-store=basic'

// Any saved file counts as an older profile, so name the new-profile shortcuts and rail as well.
const SMOKE_APP_DATA = {
  settings: {
    tabSwitchKeybindingSeed: 'done',
    searchKeybindingSeed: 'done',
    nonMacSearchKeybindingSeed: 'done',
    experimentalAppRail: true,
    telemetry: {
      optedIn: false,
      installId: '00000000-0000-4000-8000-000000000000',
      existedBeforeTelemetryRelease: false
    }
  },
  onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
  ui: { contextualToursAutoEligible: false }
}

export function writeSmokeProfile(profileDir, port, environments = []) {
  const tokenFile = join(profileDir, 'smoke-engine.token')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(tokenFile, SMOKE_ENGINE_TOKEN, { mode: 0o600 })
  chmodSync(tokenFile, 0o600)
  const settingsDir = join(profileDir, 'plugins-data', 'quibo.quibo-factory')
  mkdirSync(settingsDir, { recursive: true })
  const engineUrl = `http://127.0.0.1:${port}`
  writeFileSync(
    join(settingsDir, 'settings.json'),
    JSON.stringify(
      {
        organisations: [
          { name: 'Acme Robotics', engineUrl, engineTokenFile: tokenFile, maxConcurrent: 4 },
          { name: 'Side Project', engineUrl: 'http://127.0.0.1:1', engineTokenFile: tokenFile }
        ]
      },
      null,
      2
    )
  )
  // An isolated profile starts as a new user's, and the welcome screen would cover the shell.
  const appData = join(profileDir, 'orca-data.json')
  if (!existsSync(appData)) {
    writeFileSync(appData, JSON.stringify(SMOKE_APP_DATA, null, 2))
  }
  // Always written: a reused profile must not keep a pairing from an earlier run with a second computer.
  writeFileSync(
    join(profileDir, 'orca-environments.json'),
    JSON.stringify({ version: 1, environments }, null, 2),
    { mode: 0o600 }
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      profile: { type: 'string' },
      port: { type: 'string', default: '47811' },
      machines: { type: 'string', default: '1' },
      notion: { type: 'boolean', default: false }
    }
  })
  if (!values.profile) {
    console.error('quibo-cdp-smoke-engine: --profile <dir> is required')
    process.exit(2)
  }
  if (!['1', '2'].includes(values.machines)) {
    console.error(`quibo-cdp-smoke-engine: --machines must be 1 or 2, got "${values.machines}"`)
    process.exit(2)
  }
  if (values.notion && values.machines === '2') {
    console.error('quibo-cdp-smoke-engine: use --machines 2 or --notion, not both')
    process.exit(2)
  }
  const port = Number(values.port)
  const { notion } = values
  const computers = notion || values.machines === '2' ? [await startSmokeComputer({ notion })] : []
  writeSmokeProfile(
    values.profile,
    port,
    computers.map((computer) => computer.environment)
  )
  await startSmokeEngine(port)
  console.log(`smoke engine on http://127.0.0.1:${port}, profile ${values.profile}`)
  const env = Object.entries(smokeLaunchEnv(values.profile)).map(
    ([key, value]) => `${key}='${value}'`
  )
  console.log(`start the app with:\n${env.join(' ')} ${SMOKE_LAUNCH_COMMAND}`)
}
