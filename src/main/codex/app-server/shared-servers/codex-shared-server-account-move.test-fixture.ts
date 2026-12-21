import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { CodexStructuredSessionAdapter } from '../../structured/session-lifecycle/codex-structured-session-adapter'
import { CODEX_STRUCTURED_AGENT } from '../../structured/launch/codex-structured-agent-definition'
import { codexStructuredLaunchPart } from '../../structured/launch/codex-structured-launch-resolution'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as S } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import * as keptFix from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import * as liveness from '../../../provider-relay/provider-relay-run-liveness'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { CodexSharedServer } from './codex-shared-server'
import * as poolMod from './codex-shared-server-pool'
import * as relayed from './codex-shared-server-relayed.test-fixture'

type RigOptions = NonNullable<Parameters<typeof createQueuedMessageTestRig>[0]>
type AdapterDeps = ConstructorParameters<typeof CodexStructuredSessionAdapter>[0]

const roots: string[] = []
const empty = async () => ({})
const partBase = {
  resolveCommand: () => ({ command: '/usr/local/bin/codex', prefixArgs: [] }),
  resolveLaunchArgs: () => [],
  savedSession: { hasProviderTurn: async () => true }
}
export const codexHomeVar = (path: string) => ({ variable: 'CODEX_HOME' as const, path })

export async function disposeAccountMoveRigs(): Promise<void> {
  ;[installProviderRelayRoute, installProviderRelayRecords].forEach((f) => f(null))
  liveness.installProviderRelayRunGate(null)
  vi.restoreAllMocks()
  relayed.resetScriptedRelays()
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })))
}

/** A pooled Codex chat launched on account A through a scripted daemon relay; `state.home`
 *  picks the account its next launch uses. */
export async function openAccountMoveRig(opts: {
  sweep?: ConstructorParameters<typeof poolMod.CodexSharedServerPool>[1]
  /** Wraps a pooled run part's end; `end` writes it to the store. */
  endPooledRunPart?: (id: string, workload: string, end: () => Promise<void>) => Promise<void>
  relayPatch?: () => Record<string, unknown>
  rig?: Omit<RigOptions, 'attach' | 'beforeAttach'>
}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-account-move-'))
  const [A, B, H] = (roots.push(root), [join(root, 'a'), join(root, 'b'), join(root, 'h')])
  const env = { HOME: H, USERPROFILE: H, CODEX_HOME: '', ORCA_USER_DATA_PATH: join(root, 'ud') }
  Object.entries(env).forEach(([k, v]) => vi.stubEnv(k, v))
  const state = { home: A, attached: true }
  relayed.recordScriptedRelayPlacements()
  const pool = new poolMod.CodexSharedServerPool(undefined, opts.sweep)
  vi.spyOn(poolMod, 'sharedCodexServerPool').mockReturnValue(pool)
  const opens = vi.spyOn(pool, 'open')
  const row = ({ child, chatKey }: relayed.ScriptedRelay) => {
    const base = { ...keptFix.relay(child.relayId), chatKey, agent: 'codex-shared' }
    return { ...base, attached: state.attached, ...opts.relayPatch?.() }
  }
  const client = keptFix.daemon(keptFix.INSTANCE, () => relayed.scriptedRelays().map(row))
  const [current, all, idleStopMs] = [async () => client, async () => [client], () => null]
  installProviderRelayRoute({ current, all, appVersion: 'test', idleStopMs })
  let resolveLaunch!: AdapterDeps['resolveLaunch']
  let host!: Awaited<ReturnType<typeof createQueuedMessageTestRig>>['host']
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: (i) => resolveLaunch(i),
    sharedServers: () => true,
    onChildWorkEvidence: (id, evidence, producer) =>
      host.publishChildWorkEvidence(id, evidence, producer),
    onDispatchSettledLate: (o) => host.settleLateDispatch(o),
    onEvent: (e) =>
      e.type === 'options-reported' || (e.type === 'ended' && 'cause' in e)
        ? host.handleAdapterEvent(e)
        : undefined,
    readProcessStartTime: async () => 1
  })
  const rig = await createQueuedMessageTestRig({
    ...opts.rig,
    attach: { accountHome: codexHomeVar(A) },
    hostDeps: {
      ...opts.rig?.hostDeps,
      adapter,
      launchAccountHome: async () => codexHomeVar(state.home)
    },
    beforeAttach: (created, dir) => {
      host = created
      const { store } = host.deps
      const write = (id: string, workload: string) =>
        store.updateRecord(id, { kind: 'pooled-run-part-ended', workload }).then(() => {})
      installProviderRelayRecords({
        get: (id) => store.getRecord(id),
        list: () => store.listRecords(),
        endPooledRunPart: (id, w) =>
          opts.endPooledRunPart ? opts.endPooledRunPart(id, w, () => write(id, w)) : write(id, w)
      })
      const prepareLaunchAccountHome = async () => ({
        route: 'managed' as const,
        home: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, state.home),
        accountId: state.home === A ? 'A' : 'B'
      })
      const part = codexStructuredLaunchPart({ ...partBase, prepareLaunchAccountHome })
      const noEnv = { resolveBaseEnvironment: empty, resolveAgentEnvironment: empty }
      const base = { store, resolveWorkspacePath: async () => dir, ...noEnv }
      const compose = composeStructuredLaunch(CODEX_STRUCTURED_AGENT, base, part)
      resolveLaunch = async (i) => ({ ...(await compose(i)), codexVersion: 'codex-cli 0.167.0' })
    }
  })
  const child = (id = S) => rig.host.collaboratorsForTests().sessions.get(id)?.child
  const record = (id = S) => rig.store.getRecord(id)!
  /** The first pooled lease and the shared server behind it. */
  const firstLease = async () => {
    const lease = relayed.leaseOf(await opens.mock.results[0]?.value)
    if (!(lease.host instanceof CodexSharedServer)) {
      throw new Error('expected shared server')
    }
    return { lease, server: lease.host }
  }
  /** Hands the shared server's kept agent back to its daemon, which then reports it detached. */
  const handBack = async (server: CodexSharedServer, waitDetached = false) => {
    expect(await server.keep.handToDaemon(null)).toBe(true)
    server.exitedWith(new Error('codex app-server handed back to its daemon'))
    state.attached = false
    liveness.installProviderRelayRunGate(async (id, o) => {
      const r = rig.store.getRecord(id)
      return r ? liveness.providerRelayRunLiveness(r, { ...o, fresh: true }) : 'gone'
    })
    await (waitDetached && eventually(() => expect(child()).toBeNull()))
  }
  return { A, B, state, pool, adapter, rig, child, record, firstLease, handBack }
}
