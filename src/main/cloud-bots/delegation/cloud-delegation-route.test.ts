import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcResponse } from '../../runtime/rpc/core'
import { ORCHESTRATION_METHODS } from '../../runtime/rpc/methods/orchestration/orchestration'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from '../../runtime/orchestration/federation/environment-transport'
import { FakeSandboxControl } from './cloud-delegation-fake-sc.test-fixture'
import {
  installCloudDelegationService,
  type CloudDelegationService
} from './cloud-delegation-service'
import { getCloudDelegation } from './cloud-delegation-records'
import { CLOUD_DELEGATION_RUNTIME_CAPABILITY } from '../../../shared/orchestration/cloud-delegation-runtime-capability'

const Receipt = z.looseObject({ dispatchId: z.string(), taskId: z.string() })
const COORDINATOR_PANE = 'tab_coord:11111111-1111-4111-8111-111111111111'
const DEV_B: OrchestrationWorkerServer = {
  environmentId: 'env_b',
  name: 'devB',
  peerFingerprint: 'Zmh6rfhivXdsj8GLjp-OIAiXFIVu4jOzkCpZHQ1fKSU',
  homePeerFingerprint: 'd9b49845ccf7825b16d8a6026f24f283a700ec94ad6e750e0ff344db365934a0',
  pairingRevision: 1
}

describe('worker-start --on cloud', () => {
  let dir: string
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let dispatcher: RpcDispatcher
  let sc: FakeSandboxControl
  let resolved: string[]
  let sentToServer: string[]
  let enabled: boolean
  let service: CloudDelegationService | null
  let sequence = 0
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()

  const transport = (): OrchestrationEnvironmentTransport => ({
    resolve: (selector) => {
      resolved.push(selector)
      if (selector !== 'devB' && selector !== 'env_b') {
        throw new Error(`No server named ${selector}`)
      }
      return DEV_B
    },
    hasEnvironment: () => true,
    call: async (_selector, method) => {
      const ok = (result: unknown): RuntimeRpcResponse<unknown> => ({
        id: method,
        ok: true,
        result,
        _meta: { runtimeId: 'runtime_b' }
      })
      if (method === 'status.get') {
        return ok({
          runtimeId: 'runtime_b',
          capabilities: [
            ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
            ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
          ]
        })
      }
      if (method === 'orchestration.peerMailPull') {
        await new Promise((resolve) => setImmediate(resolve))
        return ok({ items: [] })
      }
      sentToServer.push(method)
      return ok({ dispatchId: 'ctx_b1', run: { id: 'run_on_b' }, state: 'ready' })
    }
  })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cloud-delegation-route-'))
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    writeFileSync(join(dir, 'a.txt'), 'a')
    git('add', '.')
    git('commit', '-q', '-m', 'first')
    sc = new FakeSandboxControl()
    resolved = []
    sentToServer = []
    enabled = true
    db = new OrchestrationDb(':memory:')
    runtime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport()
    })
    vi.spyOn(runtime, 'readMachineName').mockReturnValue('Mac A')
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord' ? COORDINATOR_PANE : null
    )
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord' ? COORDINATOR_PANE : null
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start reads only path, kind, host and name.
    vi.spyOn(runtime, 'showRepo').mockResolvedValue({
      id: 'repo_a',
      path: dir,
      displayName: 'app'
    } as never)
    vi.spyOn(runtime, 'getRepoSlug').mockResolvedValue({ owner: 'acme', repo: 'app' })
    runtime.setOrchestrationDb(db)
    dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    service = null
  })

  afterEach(() => {
    service?.dispose()
    runtime.stopOrchestrationFederationRelay()
    db.close()
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  function install() {
    service = installCloudDelegationService(runtime, {
      enabled: () => enabled,
      client: () => sc.client(),
      account: () => 'org_1',
      installationId: async () => 'install-a',
      environmentFor: async () => ({ environmentId: 'env_0123456789' })
    })
  }

  function call(
    method: string,
    params: Record<string, unknown>,
    requestId?: string
  ): Promise<RpcResponse> {
    sequence += 1
    return dispatcher.dispatch({
      id: `call_${sequence}`,
      authToken: 'token',
      method,
      params,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: { paneKey: COORDINATOR_PANE },
      ...(requestId ? { orchestrationRequestId: requestId } : {})
    })
  }

  const start = (on = 'cloud', requestId = 'req-cloud-1') =>
    call(
      'orchestration.workerStart',
      { from: 'term_coord', on, spec: 'fix it', repo: 'id:repo_a' },
      requestId
    )

  it('with delegation off, `cloud` is looked up as a saved server, as before', async () => {
    install()
    enabled = false
    const response = await start()
    expect(response.ok).toBe(false)
    expect(resolved).toContain('cloud')
    expect(sc.allocated).toBe(0)
  })

  it('with no Orca Cloud on this host, `cloud` is looked up as a saved server, as before', async () => {
    const response = await start()
    expect(response.ok).toBe(false)
    expect(resolved).toContain('cloud')
  })

  it('refuses a commit that is only on this computer, before reserving anything', async () => {
    install()
    const response = await start()
    expect(response.ok).toBe(false)
    // Routed calls fail through the generic RPC mapping, as #933's cloud refusals do; the hint is the message.
    expect(response.ok ? '' : response.error.message).toContain('git push -u origin main')
    expect(sc.allocated).toBe(0)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 })
  })

  it('places a pushed commit in Orca Cloud with a durable receipt; a retry finds it', async () => {
    const head = git('rev-parse', 'HEAD')
    git('update-ref', 'refs/remotes/origin/main', head)
    install()
    const response = await start()
    expect(response.ok ? response.result : response.error).toMatchObject({
      placement: 'orca-cloud',
      state: 'accepted',
      phase: 'provisioning',
      receipt: { durable: true },
      input: { repo: 'acme/app', commit: head }
    })
    expect(resolved).not.toContain('cloud')
    const receipt = Receipt.parse(response.ok ? response.result : {})
    expect(db.getTask(receipt.taskId)?.status).toBe('dispatched')

    const again = await start()
    expect(Receipt.parse(again.ok ? again.result : {}).dispatchId).toBe(receipt.dispatchId)
    expect(sc.allocated).toBe(1)

    const show = await call('orchestration.workerShow', { dispatch: receipt.dispatchId })
    expect(show.ok ? show.result : show.error).toMatchObject({
      server: { name: 'Orca Cloud' },
      cloud: { phase: 'provisioning', delivered: false }
    })

    const stop = await call('orchestration.workerStop', { dispatch: receipt.dispatchId })
    expect(stop.ok ? stop.result : stop.error).toMatchObject({ state: 'stop_requested' })
    expect(db.getTask(receipt.taskId)?.status).toBe('blocked')
    // The stop's sync pass sends the owed cancel at once.
    const attemptId = getCloudDelegation(db, receipt.dispatchId)!.attempt_id
    await vi.waitFor(() => expect(sc.attempts.get(attemptId)?.attempt.state).toBe('cancelled'))
    await vi.waitFor(() =>
      expect(getCloudDelegation(db, receipt.dispatchId)).toMatchObject({
        state: 'settled',
        cancel_owed: 0
      })
    )
  })

  it('advertises the delegation capability only while delegation is on here', () => {
    const has = () =>
      runtime.getStatus().capabilities?.includes(CLOUD_DELEGATION_RUNTIME_CAPABILITY)
    expect(has()).toBe(false)
    install()
    expect(has()).toBe(true)
    enabled = false
    expect(has()).toBe(false)
  })

  it('leaves --on <paired server> untouched while delegation is on', async () => {
    install()
    const response = await start('devB', 'req-devb-1')
    expect(response.ok).toBe(true)
    expect(sentToServer).toContain('orchestration.workerStart')
    expect(sc.allocated).toBe(0)
  })
})
