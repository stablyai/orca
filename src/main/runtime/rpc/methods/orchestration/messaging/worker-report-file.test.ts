import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { getOptionalStructuredMessagePayload } from '../../../../../../cli/orchestration/messages/message-payload'

it('reopens the bytes of each submitted report by message after the worker folder is removed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-worker-report-'))
  const folder = join(root, 'worker')
  const harness = createOrchestrationRpcHarness()
  try {
    await mkdir(folder)
    const { db, runtime, ctx } = harness.setup(true, null, join(root, 'mail.db'))
    const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    const pane = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker' ? pane : harness.coordinatorPaneKey
    )
    const submit = async (spec: string, bytes?: Buffer, omitDispatch = false) => {
      const task = db.createTask({ spec })
      const dispatch = createRootDispatch(
        db,
        task.id,
        'term_worker',
        pane,
        undefined,
        'runtime_test:term_worker:1'
      )
      const flags = new Map([
        ['type', 'worker_done'],
        ['task-id', task.id],
        ['outcome', 'succeeded']
      ])
      if (!omitDispatch) {
        flags.set('dispatch-id', dispatch.id)
      }
      if (bytes) {
        flags.set('report-path', 'report.bin')
        await writeFile(join(folder, 'report.bin'), bytes)
      }
      const request = {
        id: spec,
        method: 'orchestration.send',
        authToken: 'test',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: `request_${spec}`,
        params: {
          from: 'term_worker',
          subject: spec,
          type: 'worker_done',
          payload: await getOptionalStructuredMessagePayload(flags, folder)
        }
      }
      if (omitDispatch) {
        const wrongFlags = new Map(flags).set('dispatch-id', 'ctx_previous')
        const wrong = await dispatcher.dispatch({
          ...request,
          orchestrationRequestId: 'request_wrong_dispatch',
          params: {
            ...request.params,
            run: dispatch.run_id,
            payload: await getOptionalStructuredMessagePayload(wrongFlags, folder)
          }
        })
        expect(wrong).toMatchObject({ ok: false, error: { code: 'dispatch_inactive' } })
        expect(db.getTask(task.id)?.status).toBe('dispatched')
      }
      const sent = await dispatcher.dispatch(request)
      expect(sent).toMatchObject({ ok: true, result: { lifecycle: { action: 'completed' } } })
      const result = JSON.parse(db.getTask(task.id)!.result!)
      return { request, messageId: result.messageId, dispatchId: dispatch.id }
    }
    const a = await submit('first', Buffer.from([0, 255, 65]), true)
    const rowCounts = db.db.prepare(`
      SELECT (SELECT COUNT(*) FROM messages) AS messages,
             (SELECT COUNT(*) FROM worker_report_files) AS files
    `)
    const before = rowCounts.get()
    const uncaptured = await dispatcher.dispatch({
      ...a.request,
      orchestrationRequestId: 'request_late_uncaptured',
      params: {
        ...a.request.params,
        payload: JSON.stringify({ outcome: 'succeeded', reportPath: 'uncaptured.bin' })
      }
    })
    expect(uncaptured).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(rowCounts.get()).toEqual(before)
    const latePayload = JSON.stringify({
      dispatchId: a.dispatchId,
      outcome: 'succeeded',
      reportPath: 'late.bin',
      reportContentBase64: 'bGF0ZQ=='
    })
    const lateMail = (subject: string, type: string | undefined, payload: string) =>
      dispatcher.dispatch({
        ...a.request,
        orchestrationRequestId: `request_${subject}`,
        params: { ...a.request.params, subject, type, payload }
      })
    for (const type of ['status', undefined]) {
      expect(await lateMail(`ordinary_${type}`, type, latePayload)).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument' }
      })
    }
    expect(rowCounts.get()).toEqual(before)
    for (const [subject, payload] of [
      ['opaque', 'plain text'],
      ['nested', '{"metadata":{"reportContentBase64":"tag"}}']
    ]) {
      expect(await lateMail(subject, 'status', payload)).toMatchObject({
        ok: true,
        result: { message: { type: 'status', payload } }
      })
    }
    expect(await lateMail('late_file', 'worker_done', latePayload)).toMatchObject({
      ok: true,
      result: { message: { type: 'status' }, lifecycle: { action: 'settled' } }
    })
    const late = db.db.prepare('SELECT id FROM messages WHERE subject = ?').get('late_file')
    expect(await harness.call('orchestration.inbox', { report: late?.id }, ctx)).toMatchObject({
      reportFile: { dispatchId: a.dispatchId, reportPath: 'late.bin', contentBase64: 'bGF0ZQ==' }
    })
    const b = await submit('second', Buffer.from('B\r\n'))
    const body = await submit('plain')
    await rm(folder, { recursive: true })
    const reopened = harness.reopenDatabase()
    for (const [report, contentBase64] of [
      [a, 'AP9B'],
      [b, 'Qg0K']
    ] as const) {
      const read = await harness.call('orchestration.inbox', { report: report.messageId }, ctx)
      expect(read).toMatchObject({
        reportFile: {
          messageId: report.messageId,
          dispatchId: report.dispatchId,
          reportPath: 'report.bin',
          contentBase64,
          sha256: createHash('sha256').update(Buffer.from(contentBase64, 'base64')).digest('hex')
        }
      })
    }
    await expect(
      harness.call('orchestration.inbox', { report: a.messageId, terminal: 'term_worker' }, ctx)
    ).rejects.toThrow('no captured report')
    await expect(
      getOptionalStructuredMessagePayload(
        new Map([
          ['type', 'worker_done'],
          ['report-path', 'missing.bin']
        ]),
        root
      )
    ).rejects.toThrow('Cannot capture --report-path')
    expect(await dispatcher.dispatch(a.request)).toMatchObject({
      ok: true,
      result: { message: { id: a.messageId }, mutation: { replayed: true } }
    })
    await expect(
      harness.call('orchestration.inbox', { report: body.messageId }, ctx)
    ).rejects.toThrow('no captured report')
    reopened.db.prepare('DELETE FROM messages WHERE id = ?').run(a.messageId)
    expect(
      reopened.db.prepare('SELECT 1 FROM worker_report_files WHERE message_id = ?').get(a.messageId)
    ).toBeUndefined()
  } finally {
    harness.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})
