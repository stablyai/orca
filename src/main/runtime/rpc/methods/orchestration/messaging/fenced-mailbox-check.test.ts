import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../../../../../../cli/runtime/client'
import { setAppEnvironment } from '../../../../../../shared/app-lifecycle/app-environment'
import type { OrchestrationCompatibilityEvidence } from '../../../../../../shared/orchestration/orchestration-compatibility-evidence'
import { FENCED_MAILBOX_CHECK_METHOD } from '../../../../../../shared/orchestration/orchestration-rpc-contract'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { createNodeServiceEnvironment } from '../../../../../backend/node-service-environment'
import { startOrcadFencedMailbox } from '../../../../../orcad/host-runtime/orcad-fenced-mailbox'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  currentFencedDispatchRecipient,
  enqueueFencedDispatchMail
} from '../../../../orchestration/db/messages/fenced-dispatch-mail'
import type { OrchestrationCompatibilityTerminalAuthority } from '../../../../orchestration/terminal-authority/orchestration-compatibility-authority'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { RpcDispatcher } from '../../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { OrcaRuntimeRpcServer } from '../../../server/runtime-rpc'
import { STATUS_METHODS } from '../../host-management/status'
import { TERMINAL_QUERY_METHODS } from '../../terminal/terminal-query-methods'
import { ORCHESTRATION_METHODS } from '../orchestration'

const actor = { issuer: 'fixture-issuer', subject: 'fixture-subject', label: 'Alfredo' }
const body = 'Private delivery to one worker.'
const evidence = {
  terminalHandle: 'term_worker',
  paneKey: 'tab_worker:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  launchToken: 'fixture-launch-token'
}
const launchTokenHash = createHash('sha256').update(evidence.launchToken).digest('hex')
const owner: RpcDispatchStreamingOptions = {
  caller: LOCAL_CLI_RPC_CALLER,
  callerScope: { kind: 'owner' }
}

describe('protected local Dispatch RPC', () => {
  let directory: string
  let runtime: OrcaRuntimeService
  let dispatcher: RpcDispatcher
  let db: OrchestrationDb
  let authority: OrchestrationCompatibilityTerminalAuthority
  let hookPresent: boolean
  let dispatchId: string
  let runId: string
  let messageId: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'orca-fenced-rpc-'))
    setAppEnvironment(
      createNodeServiceEnvironment({
        getPath: () => directory,
        getAppPath: () => directory,
        getVersion: () => '0.0.0-test',
        isPackaged: () => false
      }).environment
    )
    hookPresent = true
    runtime = new OrcaRuntimeService(null, undefined, {
      attestAgentHookCompatibilityAuthority: ({ paneKey, launchTokenHash, connectionId }) =>
        hookPresent &&
        paneKey === authority.paneKey &&
        launchTokenHash === authority.launchTokenHash &&
        connectionId === null
          ? { paneKey, source: 'current_hook' }
          : null
    })
    authority = {
      runtimeId: runtime.getRuntimeId(),
      terminalHandle: evidence.terminalHandle,
      paneKey: evidence.paneKey,
      ptyId: 'fixture-pty',
      worktreeId: 'fixture-repo::worktree',
      processIncarnation: 'fixture-pty:fixture-original',
      launchTokenHash,
      hostScope: { kind: 'local', hostId: 'local' }
    }
    vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) =>
      handle === authority.terminalHandle ? authority : null
    )
    db = new OrchestrationDb(join(directory, 'orchestration.sqlite3'))
    runtime.setOrchestrationDb(db)
    dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    const run = db.createRun({
      objective: 'private delivery',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    runId = run.id
    const task = db.createTask({ runId, spec: 'private delivery' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 2,
      taskId: task.id,
      startOptions: {}
    })
    dispatchId = dispatch.id
    const process = {
      handle: evidence.terminalHandle,
      paneKey: evidence.paneKey,
      processIncarnation: 'fixture-pty:fixture-original',
      launchTokenHash
    }
    db.prepareStartingWorkerAuthority({
      dispatchId,
      ...process,
      hostScope: JSON.stringify(authority.hostScope),
      worktreeId: authority.worktreeId,
      setupState: 'not_applicable',
      effects: []
    })
    db.markWorkerDispatchReady(dispatchId)
    const recipient = currentFencedDispatchRecipient(db, { runId, dispatchId }, process)
    if (!recipient) {
      throw new Error('No fixture recipient.')
    }
    messageId = enqueueFencedDispatchMail(
      db,
      { operationId: 'fixture-submit', actor, recipient, body },
      () => process
    ).messageId
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    runtime.stopOrchestrationFederationRelay()
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  function check(
    proof: OrchestrationCompatibilityEvidence | undefined,
    params: Record<string, unknown> = {},
    caller = owner
  ) {
    return dispatcher.dispatch(
      {
        id: 'fixture-call',
        authToken: 'fixture',
        method: FENCED_MAILBOX_CHECK_METHOD,
        params,
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: 'fixture-replay',
        orchestrationCompatibilityEvidence: proof
      },
      caller
    )
  }

  it('requires transport provenance, exact launch proof and hook attestation', async () => {
    for (const response of [
      await check(undefined),
      await check({ ...evidence, launchToken: 'wrong' }),
      await check(evidence, { dispatchId }),
      await check(evidence, {}, { caller: LOCAL_CLI_RPC_CALLER }),
      await check(evidence, {}, { ...owner, caller: DESKTOP_RPC_CALLER }),
      await check(evidence, {}, { ...owner, plugin: { key: 'fixture', name: 'Fixture' } }),
      await check(evidence, {}, { pairedDeviceId: 'fixture-device', clientKind: 'runtime' })
    ]) {
      expect(response).toMatchObject({ ok: false })
      expect(JSON.stringify(response)).not.toContain(body)
    }
    hookPresent = false
    expect(await check(evidence)).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
    hookPresent = true
    expect(await check(evidence)).toMatchObject({
      ok: true,
      result: { messages: [{ messageId, body, actor }] }
    })
    const inbox = await dispatcher.dispatch(
      { id: 'fixture-inbox', authToken: 'fixture', method: 'orchestration.inbox', params: {} },
      owner
    )
    expect(inbox).toMatchObject({ ok: true })
    expect(JSON.stringify(inbox)).not.toContain(body)
  })

  it('never replays a body to a replacement using the same mutation request ID', async () => {
    expect(await check(evidence)).toMatchObject({
      ok: true,
      result: { messages: [{ messageId, body, actor }] }
    })
    expect(db.db.prepare('SELECT COUNT(*) AS count FROM mutation_receipts').get()).toMatchObject({
      count: 0
    })
    authority.processIncarnation = 'fixture-replacement'
    expect(await check(evidence)).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
    db.db
      .prepare('UPDATE dispatch_contexts SET process_incarnation = ? WHERE id = ?')
      .run(authority.processIncarnation, dispatchId)
    expect(await check(evidence)).toMatchObject({ ok: true, result: { messages: [] } })
    expect(await check(evidence, { ack: messageId })).toMatchObject({
      ok: false,
      error: { code: 'stale_delivery' }
    })
  })

  it('acks only after offer and reauthorizes even duplicate acks after revocation', async () => {
    expect(await check(evidence, { ack: messageId })).toMatchObject({
      ok: false,
      error: { code: 'stale_delivery' }
    })
    expect(await check(evidence)).toMatchObject({ ok: true })
    for (const duplicate of [false, true]) {
      expect(await check(evidence, { ack: messageId })).toMatchObject({
        ok: true,
        result: { acknowledged: { messageId, duplicate } }
      })
    }
    expect(await check(evidence)).toMatchObject({ ok: true, result: { messages: [] } })
    db.db
      .prepare("UPDATE dispatch_contexts SET capability_revoked_at = datetime('now') WHERE id = ?")
      .run(dispatchId)
    expect(await check(evidence, { ack: messageId })).toMatchObject({
      ok: false,
      error: { code: 'consumer_fenced' }
    })
  })

  it.skipIf(!process.env.ORCA_TEST_PANEL_SOURCE)(
    'delivers a signed Python panel request through Unix and acknowledges it over RPC',
    async () => {
      const key = randomBytes(32)
      const { issuer, subject } = actor
      const socketPath = join(directory, 'mail.sock')
      const keyPath = join(directory, 'mail.key')
      const grantPath = join(directory, 'grant.json')
      const configPath = join(directory, 'mail.json')
      writeFileSync(keyPath, key, { mode: 0o600 })
      const writeGrant = (allowedRun: string) =>
        writeFileSync(
          grantPath,
          JSON.stringify({
            issuer,
            subject,
            expiresAt: Date.now() + 60_000,
            targets: [
              { runId: allowedRun, dispatchId },
              { runId, dispatchId: 'ctx_other' }
            ]
          }),
          { mode: 0o600 }
        )
      writeGrant(runId)
      writeFileSync(
        configPath,
        JSON.stringify({ issuer, subject, socketPath, keyPath, grantPath }),
        {
          mode: 0o600
        }
      )
      const list = {
        totalCount: 1,
        truncated: false,
        terminals: [
          {
            handle: evidence.terminalHandle,
            ptyId: 'fixture-pty',
            incarnationId: 'fixture-original',
            worktreeId: authority.worktreeId,
            worktreePath: directory,
            branch: 'fixture',
            tabId: 'tab_worker',
            leafId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            title: null,
            connected: true,
            writable: true,
            lastOutputAt: null,
            preview: ''
          }
        ]
      }
      vi.spyOn(runtime, 'listTerminals').mockResolvedValue(list)
      const stopMailbox = await startOrcadFencedMailbox(runtime, configPath)
      const methods = [...STATUS_METHODS, ...ORCHESTRATION_METHODS, ...TERMINAL_QUERY_METHODS]
      const other = new RpcDispatcher({ runtime, methods })
      const rpc = new OrcaRuntimeRpcServer({
        runtime,
        userDataPath: directory,
        enableWebSocket: false,
        methods
      })
      const text = 'Проверка защищённой доставки'
      function send(operation: string, target: string, expectedDispatch = dispatchId) {
        return new Promise<unknown>((resolve, reject) => {
          const child = execFile(
            'python3',
            ['.port-check/mailbox-panel-client.py', socketPath],
            {
              timeout: 5000,
              env: { ...process.env, PYTHONPATH: process.env.ORCA_TEST_PANEL_SOURCE }
            },
            (error, output) => {
              if (error) {
                reject(error)
                return
              }
              try {
                resolve(JSON.parse(output))
              } catch (parseError) {
                reject(parseError)
              }
            }
          )
          child.stdin?.end(
            JSON.stringify({
              fixture_key: key.toString('hex'),
              command: {
                actor: { issuer, subject },
                operation,
                target,
                dispatch_id: expectedDispatch,
                message: text
              }
            })
          )
        })
      }
      try {
        expect(existsSync(socketPath)).toBe(true)
        await rpc.start()
        const guestResult = await other.dispatch(
          { id: 'fixture-inventory', authToken: 'fixture', method: 'terminal.list', params: {} },
          { ...owner, caller: DESKTOP_RPC_CALLER }
        )
        expect(guestResult).toMatchObject({ ok: true, result: list })
        expect(JSON.stringify(guestResult)).not.toContain('mailboxRef')
        vi.stubEnv('ORCA_TERMINAL_HANDLE', evidence.terminalHandle)
        vi.stubEnv('ORCA_PANE_KEY', evidence.paneKey)
        vi.stubEnv('ORCA_AGENT_LAUNCH_TOKEN', evidence.launchToken)
        vi.stubEnv('ORCA_USER_DATA_PATH', directory)
        vi.stubEnv('ORCA_SESSION_TOOL_TOKEN', undefined)
        const cliModule = '../../../../../../cli/index'
        const { main } = await import(cliModule)
        const runCommand = async (...args: string[]): Promise<unknown> => {
          const previousExitCode = process.exitCode
          const output = vi.spyOn(console, 'log').mockImplementation(() => {})
          process.exitCode = undefined
          try {
            await main([
              'orchestration',
              'protected-check',
              '--environment',
              'local',
              '--json',
              ...args
            ])
            expect(process.exitCode).toBeUndefined()
            expect(output).toHaveBeenCalledTimes(1)
            const raw: unknown = output.mock.lastCall?.[0]
            return typeof raw === 'string' ? JSON.parse(raw) : undefined
          } finally {
            output.mockRestore()
            process.exitCode = previousExitCode
          }
        }
        const cli = new RuntimeClient(directory, 3000, null, null)
        const inventory = () =>
          cli.call<{ terminals: { mailboxRef?: string }[] }>('terminal.list', {})
        const target = (await inventory()).result.terminals[0]?.mailboxRef
        if (!target) {
          throw new Error('No protected inventory reference published.')
        }
        expect(target).toMatch(/^[a-f0-9]{32}$/)
        const operation = 'a'.repeat(32)
        expect(await send(operation, target, 'ctx_other')).toMatchObject({
          state: 'target_changed',
          dispatch_id: 'ctx_other'
        })
        const receipt = await send(operation, target)
        expect(receipt).toMatchObject({
          state: 'queued',
          dispatch_id: dispatchId,
          message_id: expect.stringMatching(/^msg_/)
        })
        const stored = db.db
          .prepare('SELECT message_id FROM fenced_dispatch_mail WHERE operation_id = ?')
          .get(operation)
        if (typeof stored?.message_id !== 'string') {
          throw new Error('No persisted message.')
        }
        const id = stored.message_id
        expect(receipt).toMatchObject({ message_id: id })
        expect(await runCommand()).toMatchObject({
          ok: true,
          result: { messages: expect.arrayContaining([{ messageId: id, body: text, actor }]) }
        })
        expect(await runCommand('--ack', id)).toMatchObject({
          ok: true,
          result: { acknowledged: { messageId: id, duplicate: false } }
        })
        writeGrant('run_other')
        expect((await inventory()).result.terminals[0]?.mailboxRef).toBeUndefined()
        await expect(send(operation, target)).rejects.toThrow(/Incomplete mailbox response/)
        writeGrant(runId)
        authority.processIncarnation = 'fixture-replacement'
        expect((await inventory()).result.terminals[0]?.mailboxRef).toBeUndefined()
        expect(await send(operation, target)).toEqual(receipt)
        expect(await send('b'.repeat(32), target)).toMatchObject({ state: 'target_changed' })
        rmSync(grantPath)
        authority.processIncarnation = 'fixture-pty:fixture-original'
        expect((await inventory()).result.terminals[0]?.mailboxRef).toBeUndefined()
        await expect(send(operation, target)).rejects.toThrow(/Incomplete mailbox response/)
        expect(
          db.db.prepare('SELECT COUNT(*) AS count FROM fenced_dispatch_mail').get()
        ).toMatchObject({
          count: 2
        })
        authority.processIncarnation = 'fixture-replacement'
        await expect(cli.call(FENCED_MAILBOX_CHECK_METHOD, {})).rejects.toMatchObject({
          code: 'consumer_fenced'
        })
      } finally {
        await Promise.all([rpc.stop(), stopMailbox()])
      }
      expect(existsSync(socketPath)).toBe(false)
    }
  )
})
