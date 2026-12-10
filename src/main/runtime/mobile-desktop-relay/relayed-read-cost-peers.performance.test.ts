// The paired server and the phone of the end-to-end relayed read-cost measurement, each in its own
// process so each one's CPU is its own. Started only by relayed-read-cost-e2e.performance.test.ts,
// which sets ORCA_READ_COST_ROLE; it drives each over a local HTTP control port.
import { writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { MOBILE_RELAY_HOST_WORKTREES_METHOD } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { describe, it } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { publishHostDescriptor } from '../hosts/platform-probe/host-descriptor'
import { STATUS_METHODS } from '../rpc/methods/host-management/status'
import { WORKTREE_CATALOG_METHODS } from '../rpc/methods/workspaces/worktree-catalog-methods'
import { OrcaRuntimeService } from '../orca-runtime'
import { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'

const role = process.env.ORCA_READ_COST_ROLE
const controlFile = process.env.ORCA_READ_COST_FILE ?? ''

let count = 0
let agentBytes = 0
let realShape = false
let version = 0

// The median row of a real server's `worktree ps` (about 175 JSON structural tokens and 3 KB), by
// shape only: what a real row carries beyond the harness fields. The comment pads it to size.
function realRowFields(name: string, index: number) {
  const item = (provider: string, number: number) => ({
    provider,
    type: 'issue',
    number,
    identifier: `ENG-${number}`,
    title: `Tracked work for ${name}`,
    url: `https://tracker.example/${provider}/${number}`,
    linearIdentifier: `ENG-${number}`,
    linearWorkspaceId: 'workspace-1',
    linearOrganizationUrlKey: 'org'
  })
  return {
    identity: { key: `local::${name}`, executionHostId: 'local', instanceId: `inst-${index}` },
    terminalPlatform: 'darwin',
    defaultBranch: false,
    worktreeInstanceId: `inst-${index}`,
    workspaceLineage: null,
    manualOrder: index,
    createdAt: 1_690_000_000_000 + index,
    creatorProvenance: { kind: 'user' },
    linkedPR: {
      number: 1000 + index,
      state: 'OPEN',
      title: `PR for ${name}`,
      url: `https://code.example/pull/${1000 + index}`,
      checksStatus: 'success',
      checksSummary: {
        state: 'success',
        total: 24,
        passed: 22,
        failed: 0,
        cancelled: 0,
        pending: 0,
        neutral: 2
      }
    },
    linkedLinearIssue: `ENG-${index}`,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    linkedItems: [item('linear', index), item('github', 10_000 + index)],
    comment: `Notes for ${name}. `.repeat(80).slice(0, 1_060),
    isActive: false,
    unverifiableTerminalCount: 0,
    status: 'idle',
    sidebarStatus: 'idle',
    terminalVerdict: 'none',
    environment: { id: 'local', name: 'This Mac' },
    parent: null,
    address: {
      environment: 'local',
      worktree: `repo-${index % 12}/${name}`,
      line: `repo-${index % 12} · feature/${name}`
    }
  }
}

// Fields as a server's own rows carry them. `agentBytes` sizes each row's agent payload, which is what
// makes real rows large; only row 0 moves between scans (its output and its agent's state).
function serverRow(index: number) {
  const name = `wt-${String(index).padStart(5, '0')}`
  const moving = index === 0 ? version : 0
  const agent = {
    paneKey: `${name}:1`,
    state: index === 0 ? `s${version}` : 'idle',
    agentType: 'claude',
    ...(agentBytes > 0
      ? { lastAssistantMessage: `${name} `.repeat(Math.ceil(agentBytes / 9)).slice(0, agentBytes) }
      : {})
  }
  return {
    workspaceKind: 'git',
    worktreeId: `repo-${index % 12}::/srv/projects/repo-${index % 12}/${name}`,
    repoId: `repo-${index % 12}`,
    hostId: 'local',
    repo: `repo-${index % 12}`,
    path: `/srv/projects/repo-${index % 12}/${name}`,
    branch: `feature/${name}`,
    isArchived: false,
    isMainWorktree: index % 12 === 0,
    hasHostSidebarActivity: index % 7 === 0,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: name,
    workspaceStatus: 'active',
    sortOrder: index,
    lastActivityAt: 1_700_000_000_000 + index,
    linkedIssue: null,
    linkedPR:
      index % 5 === 0
        ? {
            number: 1000 + index,
            state: 'OPEN',
            title: `PR for ${name}`,
            url: `https://x/${index}`
          }
        : null,
    unread: false,
    isPinned: false,
    liveTerminalCount: index % 3,
    hasAttachedPty: index % 3 !== 0,
    preview: `$ build ${name} … step ${moving}`,
    lastOutputAt: 1_700_000_000_000 + moving * 1000,
    agents: agentBytes > 0 || index % 4 === 0 ? [agent] : [],
    ...(realShape ? realRowFields(name, index) : {})
  }
}

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  let text = ''
  for await (const chunk of request) {
    text += String(chunk)
  }
  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

// Answers commands until /stop; the file names the port once it listens.
async function control(
  handle: (path: string, input: Record<string, unknown>) => Promise<unknown>,
  extra: Record<string, unknown>
): Promise<void> {
  await new Promise<void>((resolve) => {
    const http = createServer((request, response) => {
      void body(request).then(async (input) => {
        if (request.url === '/stop') {
          response.end('{}')
          http.close()
          resolve()
          return
        }
        response.end(JSON.stringify(await handle(request.url ?? '', input)))
      })
    })
    http.listen(0, '127.0.0.1', () => {
      const address = http.address()
      const port = typeof address === 'object' && address ? address.port : 0
      writeFileSync(controlFile, JSON.stringify({ port, ...extra }))
    })
  })
}

describe.runIf(role === 'host')('relayed read-cost peer: paired server', () => {
  it('serves worktree.ps until stopped', async () => {
    const runtime = new OrcaRuntimeService()
    // A fresh scan per call, as the real one builds its rows.
    runtime.getWorktreePs = (async () => ({
      worktrees: Array.from({ length: count }, (_, index) => serverRow(index)),
      totalCount: count,
      truncated: false
    })) as never
    const server = new OrcaRuntimeRpcServer({
      runtime,
      userDataPath: process.env.ORCA_READ_COST_USER_DATA ?? '',
      enableWebSocket: true,
      wsPort: 0,
      methods: [...STATUS_METHODS, ...WORKTREE_CATALOG_METHODS]
    })
    await server.start()
    // A running server answers the installation-id read from its published descriptor, in memory.
    publishHostDescriptor(runtime.getRuntimeId(), { installationId: 'install-1' } as never)
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Host'
    })
    if (!offer.available) {
      throw new Error('WebSocket pairing unavailable')
    }
    await control(
      async (path, input) => {
        if (path === '/rows') {
          count = Number(input.count)
          agentBytes = Number(input.agentBytes)
          realShape = input.realShape === true
          version += 1
          const rows = Array.from({ length: count }, (_, index) => serverRow(index))
          // The server's own reply size, which is what the single-reply limit applies to.
          const text = JSON.stringify({ worktrees: rows })
          return {
            replyBytes: Buffer.byteLength(text),
            // The JSON structure a reader's parse limit counts: brackets, commas and colons outside strings.
            replyTokens: text.replace(/"(?:[^"\\]|\\.)*"/g, '').replace(/[^{}[\],:]/g, '').length
          }
        } else if (path === '/change') {
          version += 1
        }
        return { cpu: process.cpuUsage() }
      },
      { pairingUrl: offer.pairingUrl, runtimeId: runtime.getRuntimeId() }
    )
    await server.stop()
  }, 7_200_000)
})

describe.runIf(role === 'phone')('relayed read-cost peer: phone', () => {
  it('reads relayed rows through the desktop until stopped', async () => {
    const link = new RemoteRuntimeSharedControlConnection(
      pairedRuntimeConnectionFromOffer(parsePairingCode(process.env.ORCA_READ_COST_PAIRING ?? '')!)
    )
    await control(async (path, input) => {
      if (path !== '/read') {
        return {}
      }
      const response = await link.request<Record<string, unknown>>(
        MOBILE_RELAY_HOST_WORKTREES_METHOD,
        input,
        60_000
      )
      const text = JSON.stringify(response)
      const result = (response.ok ? response.result : {}) as Record<string, unknown>
      return {
        ok: response.ok,
        error: response.ok ? null : response.error.code,
        bytes: Buffer.byteLength(text),
        body: text.length < 400 ? text : null,
        snapshotId: result.snapshotId ?? null,
        shape:
          'unchanged' in result
            ? 'unchanged'
            : 'rowsFromBase' in result
              ? 'delta'
              : Array.isArray(result.worktrees)
                ? 'full'
                : 'none'
      }
    }, {})
    link.close()
  }, 7_200_000)
})
