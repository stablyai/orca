import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { captureWorkerResumeSession } from './worker-resume-session-capture'

const databases: OrchestrationDb[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
  vi.unstubAllEnvs()
})

function fixture() {
  const evidence = resolve(__dirname, '../../../../../../../../tmp-evidence', 'doubao-session-capture')
  mkdirSync(evidence, { recursive: true })
  const root = mkdtempSync(join(evidence, 'case-'))
  const receiptDir = join(root, 'orca-doubao-adapter-session')
  mkdirSync(receiptDir)
  vi.stubEnv('TMPDIR', root)
  vi.stubEnv('TEMP', root)
  vi.stubEnv('TMP', root)
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'fictional task' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'doubao' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: 'term_fixture_capture',
    paneKey: 'tab_fixture:capture',
    processIncarnation: 'fixture-incarnation-capture',
    worktreeId: 'worktree_fixture_capture',
    effects: [],
    setupState: 'not_applicable',
    terminalOwnership: 'created'
  })
  const resource = db.getWorkerTerminalResourceByOwner(dispatch.id)!
  const attachedAt = Date.now() - 200
  const receipt = {
    nonce: '0123456789abcdef',
    terminalHandle: 'term_fixture_capture',
    paneKey: 'tab_fixture:capture',
    dispatchId: dispatch.id,
    sessionId: 'fixture-session-capture',
    startedAt: attachedAt + 1,
    capturedAt: attachedAt + 2
  }
  return {
    db,
    receipt,
    write: (changes: Record<string, unknown> = {}) => {
      writeFileSync(join(receiptDir, `${receipt.nonce}.json`), JSON.stringify({ ...receipt, ...changes }))
      writeFileSync(
        join(receiptDir, `${Buffer.from(resource.terminal_handle).toString('base64url')}.json`),
        JSON.stringify({ nonce: receipt.nonce })
      )
    },
    writeIndex: (index: Record<string, unknown>) => writeFileSync(
      join(receiptDir, `${Buffer.from(resource.terminal_handle).toString('base64url')}.json`), JSON.stringify(index)
    ),
    capture: () => captureWorkerResumeSession(
      { getExactWorkerProviderSession: () => null }, db, resource, attachedAt
    ),
    saved: () => db.getWorkerTerminalResource(resource.id)?.resume_session
  }
}

describe('Doubao adapter session receipt capture', () => {
  it('persists the captured provider session through real worker lineage storage', () => {
    const fx = fixture()
    fx.write()
    fx.capture()
    expect(JSON.parse(fx.saved()!)).toEqual({
      agent: 'doubao',
      providerSession: { key: 'session_id', id: 'fixture-session-capture' },
      connectionId: null
    })
  })

  it.each([
    ['different terminal', { terminalHandle: 'term_other' }],
    ['different pane', { paneKey: 'tab_other:leaf' }],
    ['different launch', { dispatchId: 'ctx_other_launch' }],
    ['unbound launch', { dispatchId: null }],
    ['missing adapter nonce', { nonce: undefined }],
    ['malformed adapter nonce', { nonce: 'not-a-launch-nonce' }],
    ['nonce different from receipt filename', { nonce: 'fedcba9876543210' }],
    ['stale launch', { startedAt: 1 }],
    ['capture before launch', { capturedAt: 1 }],
    ['future capture', { capturedAt: Date.now() + 120_000 }],
    ['invalid start', { startedAt: 'invalid' }],
    ['empty id', { sessionId: '' }],
    ['whitespace id', { sessionId: '   ' }],
    ['option-shaped id', { sessionId: '-fixture-session' }],
    ['control character id', { sessionId: 'fixture\u0000session' }],
    ['overlong provider id', { sessionId: 'x'.repeat(513) }],
    ['oversized id', { sessionId: 'x'.repeat(16 * 1024 + 1) }]
  ])('rejects a receipt with %s', (_label, changes) => {
    const fx = fixture()
    fx.write(changes)
    fx.capture()
    expect(fx.saved()).toBeNull()
  })

  it('refuses a full receipt planted only at the predictable handle index', () => {
    const fx = fixture()
    fx.writeIndex(fx.receipt)
    fx.capture()
    expect(fx.saved()).toBeNull()
  })

  it('refuses a handle index pointing at a different nonce', () => {
    const fx = fixture()
    fx.write()
    fx.writeIndex({ nonce: 'fedcba9876543210' })
    fx.capture()
    expect(fx.saved()).toBeNull()
  })

  it('does not erase a saved session if later receipt capture is unavailable', () => {
    const fx = fixture()
    fx.write()
    fx.capture()
    const saved = fx.saved()
    fx.write({ sessionId: '' })
    fx.capture()
    expect(fx.saved()).toBe(saved)
  })
})
