// Why: --to run: (empty id) must fail closed before insert; unknown run:<id> must keep refusing.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcContext } from '../../../core'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

describe('orchestration.send empty or unknown run: mailboxes', () => {
  const harness = createOrchestrationRpcHarness()
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let ctx: RpcContext
  let activeRunId: string | undefined

  afterEach(() => harness.cleanup())

  function setup(): void {
    ;({ db, runtime, ctx, activeRunId } = harness.setup())
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
  }

  const unreadFor = (handle: string): { n: number } => {
    const row: unknown = db.db
      .prepare(
        `SELECT COUNT(*) AS n FROM messages WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'`
      )
      .get(handle)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sqlite COUNT(*) returns { n: number }
    return row as { n: number }
  }

  const send = (to: string) =>
    harness.call(
      'orchestration.send',
      { from: 'term_coord', to, subject: 'handover', body: 'test' },
      ctx
    )

  it('refuses --to run: before writing an unread undeliverable row', async () => {
    setup()
    await expect(send('run:')).rejects.toMatchObject({
      code: 'run_not_found',
      message: expect.stringMatching(/run:/i)
    })
    expect(unreadFor('run:')).toEqual({ n: 0 })
  })

  it('refuses a blank run: id the same way', async () => {
    setup()
    await expect(send('run:   ')).rejects.toMatchObject({ code: 'run_not_found' })
    expect(unreadFor('run:   ')).toEqual({ n: 0 })
  })

  it('still refuses an unknown run:<id> without storing mail', async () => {
    setup()
    const missing = 'run:run_does_not_exist'
    await expect(send(missing)).rejects.toMatchObject({
      code: 'run_not_found',
      message: expect.stringContaining('run_does_not_exist')
    })
    expect(unreadFor(missing)).toEqual({ n: 0 })
  })

  it('still delivers a real run:<id> mailbox', async () => {
    setup()
    const to = `run:${activeRunId}`
    await expect(send(to)).resolves.toMatchObject({
      message: { to_handle: to, subject: 'handover' }
    })
    expect(unreadFor(to)).toEqual({ n: 1 })
  })
})
