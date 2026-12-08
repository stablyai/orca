import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { setTimeout as delay } from 'node:timers/promises'
import { runForkFixtures } from './journal-reader-fork-fixtures.mjs'
import {
  runLegacyFixtures,
  seedLegacyDb,
  seedNewerLegacySession
} from './journal-reader-legacy-fixtures.mjs'
import { OPERATIONS, seedFixtureDb } from './journal-reader-fixtures.mjs'
import {
  removeOversizedRecordSet,
  seedOversizedRecordSet
} from './journal-reader-oversized-fixtures.mjs'

const [electronArg, rustArg] = process.argv.slice(2)
if (!electronArg) {
  throw new Error('Usage: node journal-reader-parity.mjs ELECTRON_BINARY [RUST_READER_BINARY]')
}

const fixture = await mkdtemp(join(tmpdir(), 'orca-journal-reader-parity-'))
const dbPath = join(fixture, 'agent-session-domain.db')
const originalPath = join(fixture, 'agent-session-journal.db')

const NODE_HARNESS = `
const { Worker } = require('node:worker_threads');
const [entry, filename, originalFilename] = process.argv.slice(1);
const worker = new Worker(entry, { workerData: { filename, originalFilename } });
worker.on('message', (msg) => process.send(JSON.parse(JSON.stringify(msg, (_, value) =>
  value instanceof Map ? [...value] : value instanceof Set ? [...value] : value
))));
worker.on('error', (err) => { console.error(err); process.exit(1); });
worker.on('exit', (code) => process.exit(code));
process.on('message', (msg) => {
  if (msg && msg.type === 'shutdown') {
    void worker.terminate().then(() => process.exit(0));
  } else {
    worker.postMessage(msg);
  }
});
`

async function runChild(binary, native, projectRecords) {
  const env = {
    ORCA_BACKGROUND_LAUNCH: '1',
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...(!native ? { ELECTRON_RUN_AS_NODE: '1' } : {})
  }
  const stdio = ['ignore', 'ignore', 'inherit', 'ipc']
  const child = native
    ? spawn(resolve(binary), [dbPath, originalPath], { env, stdio, windowsHide: true })
    : spawn(
        resolve(binary),
        ['-e', NODE_HARNESS, resolve('out/main/journal-sql-reader-entry.js'), dbPath, originalPath],
        { env, stdio, windowsHide: true }
      )
  const exit = once(child, 'exit')
  void exit.catch(() => {})
  let waiter
  child.on('message', (msg) => waiter?.(msg))

  async function nextMessage(predicate) {
    const ac = new AbortController()
    try {
      return await Promise.race([
        new Promise((res) => {
          waiter = (msg) => {
            if (predicate(msg)) {
              res(msg)
            }
          }
        }),
        exit.then(([code, signal]) => {
          throw new Error(`Reader exited unexpectedly: ${code ?? signal}`)
        }),
        delay(10_000, undefined, { signal: ac.signal }).then(() => {
          throw new Error('Reader timed out')
        })
      ])
    } finally {
      ac.abort()
      waiter = undefined
    }
  }

  function normalize(reply, operation) {
    delete reply.bytes
    if (reply.result?.kind === 'records-snapshot') {
      reply.result = projectRecords(
        reply.result.snapshot,
        operation.operation.unreconciled === true
      )
    }
    return reply
  }

  try {
    const ready = await nextMessage((msg) => msg.type === 'ready' || msg.type === 'failed')
    assert.deepEqual(ready, { type: 'ready' })
    const answers = []
    let nextId = 0
    for (const operation of OPERATIONS) {
      const id = ++nextId
      const replyPromise = nextMessage((msg) => msg.id === id)
      child.send({ id, operation })
      const reply = await replyPromise
      answers.push(normalize(reply, operation))
    }

    // A single native process must serve four lanes and keep replies attached to their requests.
    const start = nextId + 1
    const burst = Array.from({ length: 80 }, (_, index) => ({
      id: ++nextId,
      lane: index % 4,
      operation: OPERATIONS[index % OPERATIONS.length]
    }))
    const replies = new Map()
    const all = nextMessage((msg) => {
      if (msg.id < start || msg.id > nextId) {
        return false
      }
      assert(!replies.has(msg.id))
      replies.set(msg.id, normalize(msg, burst[msg.id - start].operation))
      return replies.size === burst.length
    })
    for (const message of burst) {
      child.send(message)
    }
    await all
    for (const [index, { id }] of burst.entries()) {
      assert.deepEqual(replies.get(id), { ...answers[index % answers.length], id })
    }

    const sendRpc = async (operation) => {
      const id = ++nextId
      const replyPromise = nextMessage((msg) => msg.id === id)
      child.send({ id, operation })
      return { id, reply: normalize(await replyPromise, operation) }
    }
    seedOversizedRecordSet(dbPath)
    const oversizedRecords = await sendRpc({ kind: 'database', operation: { kind: 'records' } })
    removeOversizedRecordSet(dbPath)
    answers.push(oversizedRecords.reply)
    const forkSteps = await runForkFixtures(sendRpc)
    answers.push(...forkSteps)
    const legacySteps = await runLegacyFixtures(sendRpc)
    answers.push(...legacySteps)

    if (native) {
      const prepared = await sendRpc({ kind: 'conversion-prepare', sessionId: 'sess-leg-1' })
      assert.ok(prepared.reply.conversion)
      child.send({ type: 'reset-lane', lane: 0 })
      const afterReset = await sendRpc({ kind: 'conversion-page', conversionId: prepared.id })
      assert.deepEqual(afterReset.reply.error, {
        name: 'Error',
        message: 'journal conversion reader is no longer available'
      })
      // One lane's backlog must not hold up the dispatcher: lane 1 answers while lane 0 works.
      const records = { kind: 'database', operation: { kind: 'records' } }
      const backlog = Array.from({ length: 2000 }, () => ({
        id: ++nextId,
        lane: 0,
        operation: records
      }))
      const idle = { id: ++nextId, lane: 1, operation: records }
      let answered = 0
      let answeredBeforeIdle
      const drained = nextMessage((msg) => {
        if (msg.id === idle.id) {
          answeredBeforeIdle = answered
        } else {
          answered += 1
        }
        return answered === backlog.length && answeredBeforeIdle !== undefined
      })
      for (const message of [...backlog, idle]) {
        child.send(message)
      }
      await drained
      assert(answeredBeforeIdle < 1000, `idle lane waited for ${answeredBeforeIdle} replies`)

      for (const unsupported of [{ kind: 'future-unknown-op' }]) {
        const id = ++nextId
        const replyPromise = nextMessage((msg) => msg.id === id)
        child.send({ id, operation: unsupported })
        const reply = await replyPromise
        assert.equal(reply.type, 'failed')
        assert.equal(reply.error?.code, 'ORCA_RUST_UNSUPPORTED')
      }
    }

    child.send({ type: 'shutdown' })
    await Promise.race([
      exit,
      delay(5_000).then(() => {
        throw new Error('Reader did not shut down')
      })
    ])
    return answers
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }
    await exit.catch(() => {})
  }
}

try {
  seedFixtureDb(dbPath)
  seedLegacyDb(originalPath, dbPath)
  seedNewerLegacySession(originalPath)
  const nodeAnswers = await runChild(electronArg, false)
  console.log(`Node passed ${OPERATIONS.length} reader request fixtures`)
  if (rustArg) {
    const bundle = join(fixture, 'record-projection.cjs')
    await build({
      stdin: {
        contents: `
          import { projectJournalRecordSnapshot } from './src/main/runtime/agent-session/records/agent-session-record-snapshot'
          import { storedAgentSessionBackground } from './src/main/runtime/agent-session/records/agent-session-tab-table'
          export function project(snapshot, unreconciled) {
            const state = projectJournalRecordSnapshot(snapshot, unreconciled)
            return JSON.parse(JSON.stringify({
              kind: 'records',
              records: {
                ...state,
                sessionTabs: state.sessionTabs?.entries() ?? null,
                backgroundSessions: storedAgentSessionBackground(state.sessionTabs)
              }
            }, (_, value) => value instanceof Map || value instanceof Set ? [...value] : value))
          }
        `,
        resolveDir: process.cwd()
      },
      bundle: true,
      platform: 'node',
      external: ['electron'],
      outfile: bundle
    })
    const { project } = createRequire(import.meta.url)(bundle)
    const rustAnswers = await runChild(rustArg, true, project)
    assert.equal(rustAnswers.length, nodeAnswers.length)
    for (let i = 0; i < nodeAnswers.length; i++) {
      assert.deepEqual(
        rustAnswers[i],
        nodeAnswers[i],
        `Mismatch at operation ${i}: ${JSON.stringify(OPERATIONS[i])}`
      )
    }
    console.log(
      `Rust matched Node on all ${OPERATIONS.length} reader request fixtures and fallback codes, including an 80-request burst`
    )
  }
} finally {
  await rm(fixture, { recursive: true, force: true })
}
