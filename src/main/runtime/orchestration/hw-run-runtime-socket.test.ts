import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { OrcaRuntimeService } from '../orca-runtime'
import { OrchestrationDb } from './db/orchestration-db'
import { hwRunProjectRef } from './hw-run-admission'
import { createHwRunJobJournal } from './hw-run-job-journal'
import { createHwRunRuntimeSocket } from './hw-run-runtime-socket'

it.skipIf(process.platform !== 'linux')(
  'only reads and stops the native Dispatch bound by an admitted launch',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-hw-runtime-'))
    const path = join(dir, 'run.sock')
    const db = new OrchestrationDb(':memory:')
    const runtime = new OrcaRuntimeService(null)
    runtime.setOrchestrationDb(db)
    const host = { kind: 'local', hostId: 'local' } as const
    const mailAuthority = {
      runtimeId: runtime.getRuntimeId(),
      terminalHandle: 'term_mail',
      ptyId: 'lab-pty',
      worktreeId: 'repo::mail',
      processIncarnation: 'lab-pty:1',
      paneKey: 'tab_mail:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      launchTokenHash: 'lab-mail-commitment',
      hostScope: host
    }
    let mailVisible = false
    vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) =>
      mailVisible && handle === mailAuthority.terminalHandle ? mailAuthority : null
    )
    const journalDb = new Database(join(dir, 'jobs.db'))
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const actor = { issuer: 'https://example.invalid', subject: 'lab' }
    const projectRef = hwRunProjectRef('native-repo')
    let launches = 0
    let projectState: 'active' | 'paused' = 'active'
    const server = createHwRunRuntimeSocket({
      publicKey,
      policy: {
        allowedPrincipal: actor,
        projectState: (_, id) => (id === 'native-repo' ? projectState : undefined),
        nativeRepoIds: () => ['native-repo']
      },
      journal: createHwRunJobJournal(journalDb),
      runtime,
      launch: async (request, _repo, checkAdmission) => {
        await checkAdmission()
        launches += 1
        const run = db.createRun({
          objective: 'lab',
          coordinatorHandle: 'term_coord',
          coordinatorPaneKey: null
        })
        const task = db.createTask({ runId: run.id, spec: 'lab' })
        const { dispatch } = db.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 1,
          taskId: task.id,
          startOptions: {}
        })
        if (request.jobId === 'job_mail') {
          db.prepareStartingWorkerAuthority({
            dispatchId: dispatch.id,
            handle: mailAuthority.terminalHandle,
            paneKey: mailAuthority.paneKey,
            processIncarnation: mailAuthority.processIncarnation,
            launchTokenHash: mailAuthority.launchTokenHash,
            worktreeId: mailAuthority.worktreeId,
            hostScope: JSON.stringify(host),
            setupState: 'not_applicable',
            effects: [],
            terminalOwnership: 'created'
          })
          db.markWorkerDispatchReady(dispatch.id)
        }
        return { runId: run.id, taskId: task.id, dispatchId: dispatch.id }
      }
    })
    async function exchange(request: Record<string, unknown>) {
      const socket = createConnection(path)
      const reader = createInterface({ input: socket })
      const lines = reader[Symbol.asyncIterator]()
      try {
        const hello = await lines.next()
        if (hello.done) {
          throw new Error('Missing challenge')
        }
        const challenge = Buffer.from(JSON.parse(hello.value).challenge, 'base64url')
        const body = Buffer.from(JSON.stringify(request))
        const signature = sign(
          null,
          Buffer.concat([Buffer.from('orca-hw-run-v1\0'), challenge, body]),
          privateKey
        )
        const signed = {
          payload: body.toString('base64url'),
          signature: signature.toString('base64url')
        }
        socket.write(`${JSON.stringify(signed)}\n`)
        const reply = await lines.next()
        if (reply.done) {
          throw new Error('Missing reply')
        }
        return JSON.parse(reply.value)
      } finally {
        reader.close()
        socket.destroy()
      }
    }
    try {
      server.listen(path)
      await once(server, 'listening')
      const job = { actor, jobId: 'job_1' }
      const start = { ...job, op: 'submit', requestKey: 'start', projectRef, description: 'lab' }
      const concurrent = await Promise.all([exchange(start), exchange(start)])
      const first = concurrent.find((reply) => reply.ok === true)
      expect(first).toMatchObject({ ok: true, result: { dispatch_id: expect.any(String) } })
      for (const reply of concurrent) {
        expect(reply).toEqual(reply.ok ? first : { ok: false, error: 'unavailable' })
      }
      expect(await exchange(start)).toEqual(first)
      expect(launches).toBe(1)
      const receipt = {
        runId: first.result.run_id,
        taskId: first.result.task_id,
        dispatchId: first.result.dispatch_id
      }
      const status = { ...job, op: 'status', receipt }
      expect(await exchange(status)).toMatchObject({ ok: true, result: { state: 'starting' } })
      expect(await exchange({ ...status, jobId: 'another_job' })).toEqual({ ok: false })
      expect(
        await exchange({ ...status, receipt: { ...receipt, taskId: 'another_task' } })
      ).toEqual({ ok: false })
      projectState = 'paused'
      expect(await exchange(status)).toMatchObject({ ok: true })
      expect(await exchange({ ...status, op: 'cancel' })).toEqual({ ok: false })
      projectState = 'active'
      const other = await exchange({ ...start, jobId: 'job_other', requestKey: 'other' })
      const otherDispatchId = other.result.dispatch_id
      const hostScope = JSON.stringify({ kind: 'local', hostId: 'local' })
      db.prepareStartingWorkerAuthority({
        dispatchId: receipt.dispatchId,
        handle: 'term_worker',
        paneKey: 'tab_worker:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        processIncarnation: 'lab-worker:1',
        worktreeId: 'repo::worktree',
        setupState: 'not_applicable',
        effects: [],
        hostScope,
        terminalOwnership: 'created'
      })
      db.markWorkerDispatchReady(receipt.dispatchId)
      const cancel = { ...status, op: 'cancel' }
      const stopUnknown = { ok: true, result: { state: 'stop_unknown' } }
      expect(
        await exchange({ ...cancel, receipt: { ...receipt, dispatchId: otherDispatchId } })
      ).toEqual({ ok: false })
      expect(await exchange(cancel)).toEqual(stopUnknown)
      expect(db.getWorkerDispatch(receipt.dispatchId)?.state).toBe('stop_unknown')
      expect(db.getWorkerDispatch(otherDispatchId)?.state).toBe('starting')
      expect(await exchange(cancel)).toEqual(stopUnknown)
      const mailLaunch = await exchange({ ...start, jobId: 'job_mail', requestKey: 'mail-start' })
      expect(mailLaunch).toMatchObject({ ok: true })
      expect(
        journalDb
          .prepare('SELECT recipient_key FROM hw_run_job_journal WHERE job_id = ?')
          .get('job_mail')?.recipient_key
      ).toBeNull()
      const mailReceipt = {
        runId: mailLaunch.result.run_id,
        taskId: mailLaunch.result.task_id,
        dispatchId: mailLaunch.result.dispatch_id
      }
      const send = {
        op: 'send',
        actor,
        jobId: 'job_mail',
        receipt: mailReceipt,
        requestKey: 'send-one',
        message: 'One message'
      }
      expect(await exchange(send)).toEqual({ ok: true, result: { state: 'target_changed' } })
      mailVisible = true
      const [queued, duplicate] = await Promise.all([exchange(send), exchange(send)])
      expect(queued).toMatchObject({
        ok: true,
        result: { state: 'queued', message_id: expect.any(String) }
      })
      expect(duplicate).toEqual(queued)
      expect(
        journalDb
          .prepare('SELECT recipient_key FROM hw_run_job_journal WHERE job_id = ?')
          .get('job_mail')?.recipient_key
      ).toEqual(expect.any(String))
      expect(await exchange(send)).toEqual(queued)
      expect(await exchange({ ...send, message: 'Different body' })).not.toMatchObject({ ok: true })
      expect(await exchange({ ...send, requestKey: 'control', message: '\u001b[2J' })).toEqual({
        ok: false
      })
      db.db
        .prepare(
          'UPDATE dispatch_contexts SET consumer_generation = consumer_generation + 1 WHERE id = ?'
        )
        .run(mailReceipt.dispatchId)
      expect(await exchange(send)).toEqual(queued)
      expect(await exchange({ ...send, requestKey: 'send-two' })).toEqual({
        ok: true,
        result: { state: 'target_changed' }
      })
      expect(db.db.prepare('SELECT count(*) AS count FROM fenced_dispatch_mail').get()?.count).toBe(
        1
      )
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      journalDb.close()
      db.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
)
