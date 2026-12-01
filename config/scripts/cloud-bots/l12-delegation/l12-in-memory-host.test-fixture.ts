// The L12 driver's in-memory harness: the real dispatcher, orchestration database (a file, so a host
// restart closes and reopens it) and delegation service, against the in-memory C1d Sandbox Control.
// A stand-in Orca Cloud worker advances an attempt one state per GET: it pushes a work branch to the
// bare `origin` when the input commit is there, and fails with ref_unreachable when it isn't.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../src/shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../../src/main/runtime/orca-runtime'
import { RpcDispatcher } from '../../../../src/main/runtime/rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../../src/main/runtime/rpc/methods/orchestration/orchestration'
import { OrchestrationDb } from '../../../../src/main/runtime/orchestration/db/orchestration-db'
import { FakeSandboxControl } from '../../../../src/main/cloud-bots/delegation/cloud-delegation-fake-sc.test-fixture'
import { CloudDelegationError } from '../../../../src/main/cloud-bots/delegation/cloud-delegation-client'
import {
  installCloudDelegationService,
  type CloudDelegationService
} from '../../../../src/main/cloud-bots/delegation/cloud-delegation-service'
import { PutDelegationAttemptRequest } from '../../../../src/shared/cloud-bots/bot-delegation-wire'
import {
  l12DelegationBranch,
  type L12Harness,
  type L12LocalRows,
  type L12ScAnswer,
  type L12StartInput,
  type L12StartResult
} from './l12-driver'
import { L12_LOCAL_ROW_SQL } from './l12-local-rows'

const COORDINATOR_PANE = 'tab_coord:11111111-1111-4111-8111-111111111111'

export class InMemoryL12Host implements L12Harness {
  readonly sc = new FakeSandboxControl()
  readonly dir = mkdtempSync(join(tmpdir(), 'l12-driver-'))
  readonly origin = join(this.dir, 'origin.git')
  readonly clone = join(this.dir, 'clone')
  private readonly dbPath = join(this.dir, 'orchestration.db')
  private db: OrchestrationDb | null = null
  private service: CloudDelegationService | null = null
  private readonly runtime: OrcaRuntimeService
  private readonly dispatcher: RpcDispatcher
  private clock = Date.UTC(2026, 11, 1)
  private sequence = 0
  /** Test hook: a branch name the R3 scratch hands back instead of an unpushed one. */
  unpushedOverride: string | null = null

  constructor(readonly host = 'desktop') {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', this.origin])
    execFileSync('git', ['clone', '-q', this.origin, this.clone], { stdio: 'ignore' })
    this.git('config', 'user.email', 'l12@example.invalid')
    this.git('config', 'user.name', 'L12')
    writeFileSync(join(this.clone, 'README.md'), 'scratch\n')
    this.git('add', '.')
    this.git('commit', '-q', '-m', 'base')
    this.git('push', '-q', 'origin', 'HEAD:main')
    this.git('fetch', '-q', 'origin')
    this.runtime = new OrcaRuntimeService(null)
    vi.spyOn(this.runtime, 'readMachineName').mockReturnValue('L12 host')
    for (const method of ['getTerminalPaneKey', 'getLiveTerminalPaneKey'] as const) {
      vi.spyOn(this.runtime, method).mockImplementation((handle) =>
        handle === 'term_coord' ? COORDINATOR_PANE : null
      )
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start reads only path, kind, host and name.
    vi.spyOn(this.runtime, 'showRepo').mockResolvedValue({
      id: 'repo_a',
      path: this.clone,
      displayName: 'orca-bots-scratch'
    } as never)
    vi.spyOn(this.runtime, 'getRepoSlug').mockResolvedValue({
      owner: 'stablyai',
      repo: 'orca-bots-scratch'
    })
    this.dispatcher = new RpcDispatcher({ runtime: this.runtime, methods: ORCHESTRATION_METHODS })
    this.open()
  }

  now(): number {
    return this.clock
  }

  async sleep(ms: number): Promise<void> {
    this.clock += ms
    // A delegation sync pass is promise work only; a few turns let one finish.
    for (let i = 0; i < 5; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  async start(input: L12StartInput): Promise<L12StartResult> {
    this.sequence += 1
    const response = await this.dispatcher.dispatch({
      id: `call_${this.sequence}`,
      authToken: 'token',
      method: 'orchestration.workerStart',
      params: {
        from: 'term_coord',
        on: 'cloud',
        spec: input.spec,
        repo: input.repo,
        ...(input.baseBranch ? { baseBranch: input.baseBranch } : {})
      },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: { paneKey: COORDINATOR_PANE },
      orchestrationRequestId: `req-l12-${this.sequence}`
    })
    return response.ok
      ? { ok: true, receipt: response.result as Record<string, unknown> }
      : { ok: false, code: response.error.code, message: response.error.message }
  }

  async scGet(attemptId: string): Promise<L12ScAnswer> {
    this.advanceWorker(attemptId)
    try {
      return { found: true, attempt: await this.sc.client().get(attemptId) }
    } catch (error) {
      if (error instanceof CloudDelegationError) {
        return { found: false, status: error.status, code: error.code }
      }
      throw error
    }
  }

  async localRows(ids: { dispatchId: string; taskId: string }): Promise<L12LocalRows> {
    if (this.service) {
      // Stands in for the service's 15 s poll.
      this.service.kick()
      await this.sleep(0)
    }
    const db = this.db ?? new OrchestrationDb(this.dbPath)
    try {
      const one = (sql: string, ...args: string[]) =>
        (db.db.prepare(sql).get(...args) as Record<string, unknown> | undefined) ?? null
      const task = one(L12_LOCAL_ROW_SQL.task, ids.taskId)
      return {
        delegation: one(L12_LOCAL_ROW_SQL.delegation, ids.dispatchId),
        dispatch: one(L12_LOCAL_ROW_SQL.dispatch, ids.dispatchId),
        task: task ? { id: String(task.id), status: String(task.status) } : null,
        workerDoneMails: Number(
          one(L12_LOCAL_ROW_SQL.workerDoneMails, `dispatch:${ids.dispatchId}`)?.n
        ),
        delegationCount: Number(one(L12_LOCAL_ROW_SQL.delegationCount)?.n)
      }
    } finally {
      if (db !== this.db) {
        db.close()
      }
    }
  }

  async hostDown(): Promise<void> {
    this.service?.dispose()
    this.service = null
    this.db?.close()
    this.db = null
  }

  async hostUp(): Promise<void> {
    this.open()
    await this.sleep(0)
  }

  async remoteBranch(branch: string): Promise<string | null> {
    const line = this.git('ls-remote', 'origin', `refs/heads/${branch}`)
    return line ? line.split(/\s+/)[0]! : null
  }

  async unpushedCommit() {
    if (this.unpushedOverride) {
      return { baseBranch: this.unpushedOverride, cleanup: async () => {} }
    }
    return this.scratchBranch('l12-unpushed', false)
  }

  async unreachableCommit() {
    return this.scratchBranch('l12-unreachable', true)
  }

  dispose(): void {
    void this.hostDown()
    this.runtime.stopOrchestrationFederationRelay()
    vi.restoreAllMocks()
    rmSync(this.dir, { recursive: true, force: true })
  }

  private open(): void {
    this.db = new OrchestrationDb(this.dbPath)
    this.runtime.setOrchestrationDb(this.db)
    this.service = installCloudDelegationService(this.runtime, {
      enabled: () => true,
      client: () => this.sc.client(),
      account: () => 'org_l12',
      installationId: async () => `install-${this.host}`,
      environmentFor: async () => ({ environmentId: 'env_0123456789' })
    })
  }

  private scratchBranch(prefix: string, tracked: boolean) {
    this.sequence += 1
    const name = `${prefix}-${this.sequence}`
    const sha = this.git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', name)
    this.git('branch', name, sha)
    if (tracked) {
      // Looks pushed here; origin never got it.
      this.git('update-ref', `refs/remotes/origin/${name}`, sha)
    }
    return {
      baseBranch: name,
      cleanup: async () => {
        this.git('branch', '-D', name)
        if (tracked) {
          this.git('update-ref', '-d', `refs/remotes/origin/${name}`)
        }
      }
    }
  }

  /** One state per look: accepted → running → succeeded or failed. */
  private advanceWorker(attemptId: string): void {
    const stored = this.sc.attempts.get(attemptId)
    if (!stored?.body) {
      return
    }
    if (stored.attempt.state === 'accepted') {
      stored.attempt = { ...stored.attempt, state: 'running' }
      return
    }
    if (stored.attempt.state !== 'running') {
      return
    }
    const input = PutDelegationAttemptRequest.parse(JSON.parse(stored.body)).repo.ref
    const reachable = (() => {
      try {
        execFileSync('git', ['--git-dir', this.origin, 'cat-file', '-e', `${input}^{commit}`], {
          stdio: 'ignore'
        })
        return true
      } catch {
        return false
      }
    })()
    if (!reachable) {
      this.sc.finish(attemptId, 'failed', {
        failure: { code: 'ref_unreachable', message: `Commit ${input} is not on GitHub.` }
      })
      return
    }
    const branch = l12DelegationBranch(attemptId)
    const sha = this.git('commit-tree', `${input}^{tree}`, '-p', input, '-m', 'add pilot/l12.txt')
    this.git('push', '-q', 'origin', `${sha}:refs/heads/${branch}`)
    this.sc.finish(attemptId, 'succeeded', {
      result: {
        outcome: 'succeeded',
        commitSha: sha,
        workRef: `refs/heads/${branch}`,
        summary: 'Added pilot/l12.txt'
      }
    })
  }

  private git(...args: string[]): string {
    return execFileSync('git', args, {
      cwd: this.clone,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  }
}
