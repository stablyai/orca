// A second fake paired computer for the CDP smoke: a WebSocket runtime with its own org, tickets,
// approval and health. Synthetic names only.
import { createServer } from 'node:http'
import nacl from 'tweetnacl'
import { WebSocketServer } from 'ws'
import { NOTION_METHODS, NOTION_ORG, NOTION_SNAPSHOT } from './quibo-cdp-smoke-notion.mjs'

const DEVICE_TOKEN = 'smoke-device-token'
const COMPUTER_NAME = 'smoke-mini'
const ORG_NAME = 'Globex Labs'
// Id prefix per org; an org the smoke has not selected is read only for its badge.
const ORGS = { [ORG_NAME]: 'g', 'Side Lab': 'side-g', 'Field Ops': 'field-g' }
const SWAPPED_ORG = 'Side Lab'
const orgsOf = (state) => (state.notion ? { [NOTION_ORG.name]: 'g' } : ORGS)
const RUNTIME_ID = 'smoke-mini-runtime'
const DAY_MS = 86_400_000

function buildSnapshot(state, orgName, now = Date.now()) {
  const prefix = ORGS[orgName]
  const ago = (min) => new Date(now - min * 60_000).toISOString()
  const ticket = (number, title, status, minutesAgo, reason = null) => ({
    id: `${prefix}${number}`,
    number,
    cardId: `T-${number}`,
    title,
    body: `Synthetic smoke ticket ${number}.`,
    status,
    reason,
    workflowName: 'build',
    updatedAt: ago(minutesAgo),
    ...state.tickets.get(`${prefix}${number}`)
  })
  const tickets = [
    ticket(201, 'Cache the search index', 'running', 4),
    ticket(202, 'Approve the invoice template', 'needs-approval', 8, 'PR ready for review'),
    ticket(203, 'Trim the nightly report', 'open', 25),
    ticket(204, 'Archive old exports', 'done', 120)
  ]
  const waiting =
    state.swapped && orgName === SWAPPED_ORG
      ? { approval: 'a2', number: 203, title: 'Trim the nightly report', pr: 78 }
      : { approval: 'a1', number: 202, title: 'Approve the invoice template', pr: 77 }
  const approvals = [
    {
      id: `${prefix}${waiting.approval}`,
      ticketId: `${prefix}${waiting.number}`,
      cardId: `T-${waiting.number}`,
      ticketTitle: waiting.title,
      kind: 'merge',
      summary: `Merge PR #${waiting.pr} into main`,
      createdAt: ago(8),
      status: 'pending',
      canDecide: true
    }
  ].filter((approval) => !state.decisions.has(approval.id))
  const count = (...statuses) => tickets.filter((t) => statuses.includes(t.status)).length
  return {
    org: {
      id: state.notion ? NOTION_ORG.id : orgName.toLowerCase().replace(' ', '-'),
      name: orgName,
      initials: orgName
        .split(' ')
        .slice(0, 2)
        .map((word) => word[0])
        .join(''),
      engineUrl: 'http://127.0.0.1:2',
      online: true,
      needsYouCount: count('needs-approval', 'needs-owner'),
      needsYouMarker: JSON.stringify([
        tickets.map((t) => [t.id, t.status]),
        approvals.map((a) => a.id)
      ]),
      openTasksCount: tickets.length - count('done'),
      runningAgentsCount: count('running'),
      error: null
    },
    online: true,
    error: null,
    actorKind: 'person',
    notionConnected: false,
    notionDataSourceName: null,
    ...(state.notion ? NOTION_SNAPSHOT : {}),
    tickets,
    approvals,
    claims: [
      {
        ticketId: `${prefix}201`,
        cardId: 'T-201',
        ticketTitle: 'Cache the search index',
        machineId: 'gm1',
        machineName: COMPUTER_NAME,
        role: 'Builder',
        claimedAt: ago(4),
        expiresAt: ago(-20),
        status: 'running'
      }
    ],
    machines: [
      { id: 'gm1', name: COMPUTER_NAME, runAgents: true, lastSeenAt: ago(0), online: true }
    ],
    projects: [{ id: 'gp1', name: 'globex-site', branch: 'main', liveSessions: 1 }],
    syncedAt: ago(0)
  }
}

const HEALTH = {
  hostname: COMPUTER_NAME,
  address: '192.0.2.20',
  cpuPercent: 37,
  memoryUsedGb: 12,
  memoryTotalGb: 32,
  memoryFreeGb: 20,
  memoryFreePercent: 63,
  workerSlotsActive: 1,
  workerSlotsMax: 3,
  engineOnline: true
}

const METHODS = {
  // Shared control is how the app notices a dropped computer. Nothing else optional is offered, so
  // the app does not open streams this fake cannot serve.
  'status.get': () => ({
    runtimeId: RUNTIME_ID,
    rendererGraphEpoch: 0,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeClientVersion: 2,
    capabilities: ['remote-runtime.shared-control.v1'],
    machineName: COMPUTER_NAME,
    hostPlatform: 'darwin',
    headlessServer: true
  }),
  'quibo.listOrgs': (state) =>
    Object.keys(orgsOf(state)).map((name) => buildSnapshot(state, name).org),
  'quibo.getMachineHealth': (state) => ({ ...HEALTH, notionConnected: state.notion }),
  'quibo.getOrgSnapshot': (state, { orgName }) => {
    if (!Object.hasOwn(orgsOf(state), orgName)) {
      throw new Error(`Unknown organisation: ${orgName}`)
    }
    return buildSnapshot(state, orgName)
  },
  'quibo.decideApproval': (state, { orgName, approvalId, decision }) => {
    if (!Object.hasOwn(orgsOf(state), orgName) || approvalId !== `${orgsOf(state)[orgName]}a1`) {
      return { ok: false, error: 'Unknown approval' }
    }
    state.received.push({ orgName, approvalId, decision })
    state.decisions.set(approvalId, decision)
    state.tickets.set(
      `${ORGS[orgName]}202`,
      decision === 'approved'
        ? { status: 'open', reason: null }
        : { status: 'needs-owner', reason: 'merge was rejected' }
    )
    return { ok: true }
  },
  'quibo.launchTicket': (state, { ticketId }) => {
    state.tickets.set(ticketId, { status: 'running', reason: null })
    return { ok: true }
  },
  // The rest is an empty host: the app reads these from every paired computer and logs a failed read.
  'repo.list': () => ({ repos: [] }),
  'project.list': () => ({ projects: [] }),
  'projectGroup.list': () => ({ groups: [] }),
  'projectHostSetup.list': () => ({ setups: [] }),
  'folderWorkspace.list': () => ({ folderWorkspaces: [] }),
  'worktree.lineageList': () => ({ lineage: {}, workspaceLineage: {} }),
  'settings.get': () => ({ settings: {} }),
  'ui.get': () => ({ ui: {} }),
  'automation.list': () => ({ automations: [] }),
  // A reading from before the reset: the app must not show its 99% as current.
  'accounts.list': () => ({
    rateLimits: {
      claude: {
        status: 'ok',
        updatedAt: Date.now() - 3 * DAY_MS,
        session: { usedPercent: 98, windowMinutes: 300, resetsAt: Date.now() - 2 * DAY_MS },
        weekly: { usedPercent: 99, windowMinutes: 10_080, resetsAt: Date.now() - DAY_MS }
      }
    }
  })
}

function answer(state, { id, method, params }) {
  const _meta = { runtimeId: RUNTIME_ID }
  const call = params?.orgName ? `${method} ${params.orgName}` : method
  state.calls[call] = (state.calls[call] ?? 0) + 1
  const fail = (code, message) => ({ id, ok: false, error: { code, message }, _meta })
  const methods = state.notion ? { ...METHODS, ...NOTION_METHODS } : METHODS
  if (!Object.hasOwn(methods, method)) {
    return fail('method_not_found', `Unknown method: ${method}`)
  }
  try {
    return { id, ok: true, result: methods[method](state, params ?? {}), _meta }
  } catch (error) {
    return fail('runtime_error', error.message)
  }
}

function seal(value, key) {
  const nonce = nacl.randomBytes(nacl.box.nonceLength)
  const box = nacl.box.after(new TextEncoder().encode(JSON.stringify(value)), nonce, key)
  return Buffer.concat([nonce, box]).toString('base64')
}

function open(frame, key) {
  const raw = new Uint8Array(Buffer.from(String(frame), 'base64'))
  const plain = nacl.box.open.after(
    raw.subarray(nacl.box.nonceLength),
    raw.subarray(0, nacl.box.nonceLength),
    key
  )
  return plain ? JSON.parse(new TextDecoder().decode(plain)) : null
}

function serveConnection(socket, secretKey, state) {
  let key = null
  let authenticated = false
  socket.on('message', (data) => {
    try {
      if (!key) {
        const hello = JSON.parse(String(data))
        // 4001 is how hosts without E2EE v2 refuse it; the app then redials with the legacy hello.
        if (hello.type !== 'e2ee_hello' || hello.v !== undefined) {
          return socket.close(4001, 'Invalid e2ee_hello')
        }
        key = nacl.box.before(new Uint8Array(Buffer.from(hello.publicKeyB64, 'base64')), secretKey)
        return socket.send(JSON.stringify({ type: 'e2ee_ready' }))
      }
      const message = open(data, key)
      if (!authenticated) {
        if (message?.type !== 'e2ee_auth' || message.deviceToken !== DEVICE_TOKEN) {
          return socket.close(4001, 'Unauthorized')
        }
        authenticated = true
        return socket.send(seal({ type: 'e2ee_authenticated' }, key))
      }
      const reply = () => socket.send(seal(answer(state, message), key))
      if (state.holdHealth && message.method === 'quibo.getMachineHealth') {
        state.heldHealth.push(reply)
        return
      }
      reply()
    } catch {
      socket.close(4001, 'Invalid message')
    }
  })
}

const CONTROLS = {
  '/hold-health': (state) => {
    state.holdHealth = true
  },
  '/release-health': (state) => {
    state.holdHealth = false
    // `ws` ignores a send on a socket that closed while its reply was held.
    state.heldHealth.splice(0).forEach((reply) => reply())
  },
  '/drop': (state, sockets) => {
    state.dropped = true
    sockets.clients.forEach((client) => client.terminate())
  },
  '/restore': (state) => {
    state.dropped = false
  },
  // Another item waits instead of the seeded one, so the count stays the same.
  '/swap-needs-you': (state) => {
    const prefix = ORGS[SWAPPED_ORG]
    state.swapped = true
    state.tickets.set(`${prefix}202`, { status: 'open', reason: null })
    state.tickets.set(`${prefix}203`, { status: 'needs-approval', reason: 'PR ready for review' })
  }
}

/**
 * Starts the computer; `environment` is its saved pairing for the profile's orca-environments.json.
 * With `notion`, its org is Notion-backed.
 */
export async function startSmokeComputer({ port = 0, notion = false } = {}) {
  const { publicKey, secretKey } = nacl.box.keyPair()
  const state = {
    notion,
    tickets: new Map(),
    decisions: new Map(),
    swapped: false,
    received: [],
    heldHealth: [],
    calls: {}
  }
  const sockets = new WebSocketServer({ noServer: true })
  // Plain HTTP is for the smoke, not the app: GET lists the decisions received and counts the held
  // health replies, GET /calls counts the RPCs served, POST runs a control, DELETE reseeds. It still
  // answers while the computer is dropped.
  const server = createServer((req, res) => {
    if (req.method === 'DELETE') {
      state.tickets.clear()
      state.decisions.clear()
      state.swapped = false
      state.received.length = 0
    }
    const control = req.method === 'POST' ? CONTROLS[req.url] : () => {}
    control?.(state, sockets)
    res.writeHead(control ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify(
        req.url === '/calls'
          ? state.calls
          : { received: state.received, heldHealth: state.heldHealth.length }
      )
    )
  })
  server.on('upgrade', (req, socket, head) => {
    if (state.dropped) {
      return socket.destroy()
    }
    sockets.handleUpgrade(req, socket, head, (client) => sockets.emit('connection', client, req))
  })
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', resolve)
  )
  sockets.on('connection', (socket) => serveConnection(socket, secretKey, state))
  const now = Date.now()
  return {
    environment: {
      id: 'smoke-mini',
      name: COMPUTER_NAME,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
      runtimeId: null,
      endpoints: [
        {
          id: 'smoke-mini-ws',
          kind: 'websocket',
          label: 'WebSocket',
          endpoint: `ws://127.0.0.1:${server.address().port}`,
          deviceToken: DEVICE_TOKEN,
          publicKeyB64: Buffer.from(publicKey).toString('base64')
        }
      ],
      preferredEndpointId: 'smoke-mini-ws'
    },
    close: () => {
      sockets.clients.forEach((client) => client.terminate())
      return new Promise((resolve) => server.close(resolve))
    }
  }
}
