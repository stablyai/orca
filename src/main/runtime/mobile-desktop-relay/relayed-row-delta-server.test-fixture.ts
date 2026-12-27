// A paired server answering worktree.ps as servers since row deltas do, behind a desktop's relay catalog.
import { vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from './mobile-relay-host-catalog'
import { describeRelayHostListing } from './mobile-relay-host-descriptions'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'

type Row = Record<string, unknown>
type WatchCallbacks = Parameters<MobileDesktopRelayHosts['watchChanges']>[2]
type Params = { afterSnapshotId?: string | null; acceptRowDelta?: true }
type Asked = Params & { params?: Params }

const ENVIRONMENT = { id: 'env-1', name: 'Build box', pairingRevision: 1, runtimeId: 'rt-1' }

// Padded, so the desktop's rank order (path among equally idle rows) is the server's order.
function row(index: number, state = 'idle'): Row {
  const name = `wt-${String(index).padStart(3, '0')}`
  return {
    worktreeId: `repo::/${name}`,
    repoId: 'repo',
    path: `/${name}`,
    preview: 'live tail',
    lastOutputAt: null,
    agents: [{ state }]
  }
}

/** A server answering worktree.ps as servers since row deltas do: coarse snapshots, deltas from a held base. */
export function relayedServer(options: {
  rowChanges: boolean
  rows?: number
  session?: () => WorkspaceSessionState | null
  /** Phones' reads hold a row watch, as on a desktop that announces row changes. */
  watched?: true
}) {
  let rows = Array.from({ length: options.rows ?? 20 }, (_, index) => row(index))
  let version = 0
  const snapshots = new Map<string, Row[]>()
  let tamper: ((reply: Record<string, unknown>) => Record<string, unknown>) | null = null
  const sent: { params: Params; literalRows: number }[] = []
  const answer = (params: Params): Record<string, unknown> => {
    if (params.afterSnapshotId === undefined && params.acceptRowDelta !== true) {
      return { worktrees: structuredClone(rows) }
    }
    const coarse = rows.map((entry) => ({ ...entry, preview: '' }))
    const snapshotId = `s${version}`
    snapshots.set(snapshotId, coarse)
    if (params.afterSnapshotId === snapshotId) {
      return { unchanged: true, snapshotId }
    }
    const base = params.afterSnapshotId ? snapshots.get(params.afterSnapshotId) : undefined
    if (!base) {
      return { worktrees: structuredClone(coarse), snapshotId }
    }
    const rowsFromBase = coarse.map((entry) => {
      // Compared as JSON, so tests can count the desktop's own deep compares.
      const serialized = JSON.stringify(entry)
      const at = base.findIndex((held) => JSON.stringify(held) === serialized)
      return at === -1 ? structuredClone(entry) : at
    })
    return { snapshotId, baseSnapshotId: params.afterSnapshotId, rowsFromBase }
  }
  let failing = false
  let release: (() => void) | null = null
  let gate: Promise<void> | null = null
  const call = vi.fn(async (_host: unknown, method: string, asked: Asked) => {
    // The desktop reads rows through rpc.callInParts; a reply this small answers in one.
    const params = method === 'rpc.callInParts' ? (asked.params ?? {}) : asked
    if (gate) {
      await gate
    }
    if (failing) {
      throw new Error('server unreachable')
    }
    let result = answer(params)
    if (tamper && 'rowsFromBase' in result) {
      result = tamper(result)
      tamper = null
    }
    const literalRows = Array.isArray(result.worktrees)
      ? result.worktrees.length
      : Array.isArray(result.rowsFromBase)
        ? result.rowsFromBase.filter((entry) => typeof entry !== 'number').length
        : 0
    sent.push({ params, literalRows })
    return { id: 'call', ok: true as const, result, _meta: { runtimeId: 'rt-1' } }
  })
  let environments = [ENVIRONMENT]
  const listing = (): MobileDesktopRelayListing => ({
    environments,
    statusByEnvironmentId: new Map([
      [
        'env-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: health reads only the protocol fields.
        {
          status: {
            capabilities: options.rowChanges
              ? [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY]
              : [],
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
          },
          checkedAt: 1
        } as unknown as RuntimeEnvironmentStatus
      ]
    ]),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  })
  const watches: WatchCallbacks[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and rows read only these.
  const hosts = {
    list: listing,
    call,
    watchChanges: (_host: unknown, _expected: unknown, callbacks: WatchCallbacks) => {
      watches.push(callbacks)
      return { close: () => {}, current: () => true }
    },
    onStatusChanged: () => () => {},
    onEnvironmentRetired: () => () => {}
  } as unknown as MobileDesktopRelayHosts
  const serverRows = new OnDemandServerWorktreeRows(hosts)
  const catalog = new MobileRelayHostCatalog({
    hosts,
    serverRows,
    hostLabelOverrides: () => new Map(),
    getWorkspaceSession: options.session ?? (() => null)
  })
  if (options.watched) {
    catalog.publishRowChanges(() => {})
  }
  // Unless watched, no row watch vouches for cached rows, so every read fetches, as after a notice.
  // A null connection is a phone without row notices: it holds no watch.
  const read = async (snapshotPoll: boolean, connectionId: string | null = 'phone-1') => {
    const phone = connectionId === null ? undefined : { connectionId, onClose: () => {} }
    const reply = await (snapshotPoll
      ? catalog.worktrees('runtime:env-1', phone, { coarseActivity: true })
      : catalog.worktrees('runtime:env-1', phone))
    return reply.worktrees!
  }
  return {
    catalog,
    read,
    sent,
    serverRows,
    describe: () => describeRelayHostListing(listing())[0]!,
    watch: () => watches.at(-1)!,
    setState: (index: number, state: string) => {
      rows = rows.map((entry, at) => (at === index ? row(index, state) : entry))
      version += 1
    },
    tamperNextDelta: (next: (reply: Record<string, unknown>) => Record<string, unknown>) => {
      tamper = next
    },
    hold: () => {
      gate = new Promise((resolve) => {
        release = resolve
      })
    },
    release: () => {
      gate = null
      release?.()
    },
    setFailing: (next: boolean) => {
      failing = next
    },
    setListed: (listed: boolean) => {
      environments = listed ? [ENVIRONMENT] : []
    }
  }
}
