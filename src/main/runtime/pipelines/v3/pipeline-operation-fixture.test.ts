import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import * as z from 'zod'
import Database from '../../../sqlite/sync-database'
import type {
  OperationDataCodec,
  OperationManifest
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type { OperationScope } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import {
  ResourceClaim,
  type ResourceAttempt
} from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import {
  isOperationObject,
  type OperationClaimPort,
  type RegisteredOperation
} from './pipeline-operation-contract'
import { PipelineOperationReportFixture } from './pipeline-operation-fixture'
import { PipelineOperationJournal } from './pipeline-operation-journal'
import { PipelineOperationRegistry, operationSha256 } from './pipeline-operation-registry'
import {
  PipelineOperationStage,
  operationStageDecision,
  type OperationStageInput
} from './pipeline-operation-stage'

const ReportId = z.enum(['r1', 'r2', 'r3'])
const Read = z.strictObject({ reportId: ReportId })
const Write = Read.extend({ text: z.string().min(1).max(128) })
const codec: OperationDataCodec = {
  // The fixture only uses flat typed inputs and small records. GL-3 supplies the production codec.
  encode: (value) =>
    JSON.stringify(value, (_key, item: unknown) =>
      isOperationObject(item)
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, item[key]])
          )
        : item
    ),
  decode: (text) => JSON.parse(text),
  validateSchema: (schema) => {
    z.literal('object').parse(schema.type)
  },
  validateValue: (schema, value) =>
    (isOperationObject(schema.properties) && Object.hasOwn(schema.properties, 'text')
      ? Write
      : Read
    ).parse(value)
}

function fixtureClaims(
  db: Database.Database,
  targetCurrent: (target: ResourceClaim['target']) => boolean
) {
  db.exec(`CREATE TABLE IF NOT EXISTS fixture_claims (
    fence INTEGER PRIMARY KEY AUTOINCREMENT, slot_key TEXT NOT NULL, claim TEXT, released INTEGER NOT NULL DEFAULT 0
  ); CREATE UNIQUE INDEX IF NOT EXISTS fixture_live_slot ON fixture_claims(slot_key) WHERE released=0;`)
  const lookup = (attempt: ResourceAttempt) => {
    const row = db
      .prepare("SELECT claim FROM fixture_claims WHERE json_extract(claim, '$.owner.effectId') = ?")
      .get(attempt.effectId)
    return row ? ResourceClaim.parse(JSON.parse(String(row.claim))) : undefined
  }
  const live = (claim: ResourceClaim) =>
    Boolean(
      db
        .prepare('SELECT fence FROM fixture_claims WHERE fence = ? AND claim = ? AND released = 0')
        .get(claim.fence, codec.encode(claim))
    )
  const claims: OperationClaimPort = {
    acquire: async (owner, target) => {
      const prior = lookup(owner)
      if (prior) {
        return { code: 'acquired', claim: prior }
      }
      if (!targetCurrent(target)) {
        return { code: 'target_changed' }
      }
      const added = db
        .prepare('INSERT OR IGNORE INTO fixture_claims (slot_key) VALUES (?)')
        .run(JSON.stringify(target.slot))
      if (added.changes !== 1) {
        return { code: 'resource_conflict' }
      }
      const claim = { owner, target, fence: Number(added.lastInsertRowid) }
      db.prepare('UPDATE fixture_claims SET claim = ? WHERE fence = ?').run(
        codec.encode(claim),
        claim.fence
      )
      return { code: 'acquired', claim }
    },
    lookup: async (attempt) => lookup(attempt),
    verify: async (claim) => ({ code: live(claim) ? 'verified' : 'resource_claim_stale' }),
    release: async (claim) => {
      const changed = db
        .prepare('UPDATE fixture_claims SET released = 1 WHERE fence = ? AND claim = ?')
        .run(claim.fence, codec.encode(claim))
      return { code: changed.changes === 1 ? 'released' : 'resource_claim_stale' }
    }
  }
  return { claims, live }
}

test.skipIf(process.platform === 'win32')(
  'reconciles a committed report after its response is lost, with the original exact request and no second delivery',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-operation-smoke-'))
    const dbPath = join(directory, 'pipeline.sqlite')
    let db = new Database(dbPath)
    try {
      const hash = createHash('sha256')
      for await (const bytes of createReadStream(process.execPath)) {
        hash.update(bytes)
      }
      const interpreter = {
        installationId: `fixture-node-${process.versions.node}`,
        sha256: hash.digest('hex')
      }
      const host = { hostId: 'fixture-host', workspaceInstanceId: 'fixture-workspace' }
      let deliveries = 0
      let allowed = true
      const start = (loseReply: boolean) => {
        const verify = (claim: ResourceClaim): boolean => live(claim)
        const fixture = new PipelineOperationReportFixture(db, codec, host, (_identity, claim) =>
          verify(claim)
        )
        const { claims, live } = fixtureClaims(
          db,
          (target) =>
            target.namespace === 'fixture.report' &&
            codec.encode(fixture.target(target.slot.key)) === codec.encode(target)
        )
        const write = fixture.register('write', interpreter, process.execPath)
        const apply = write.adapter.apply
        write.adapter.apply = async (...args) => {
          deliveries++
          const observation = await apply(...args)
          if (loseReply) {
            throw new Error('fixture_reply_lost')
          }
          return observation
        }
        const read = fixture.register('read', interpreter, process.execPath)
        const variant = (id: string, source: string): RegisteredOperation => {
          const body: OperationManifest['body'] = {
            ...read.manifest.body,
            id,
            executor: {
              ...read.manifest.body.executor,
              artifact: { path: 'prepare-report.mjs', sha256: operationSha256(source) }
            }
          }
          return {
            ...read,
            manifest: { body, digest: operationSha256(codec.encode(body)) },
            program: { ...read.program, installedArtifact: async () => Buffer.from(source) }
          }
        }
        const invalid = variant('fixture.invalid-report', 'process.stdout.write("{}")')
        const failure = variant('fixture.failed-report', 'process.exitCode = 17')
        const registry = new PipelineOperationRegistry(codec, [write, read, invalid, failure])
        const journal = new PipelineOperationJournal(db, codec)
        const stage = new PipelineOperationStage({
          codec,
          registry,
          claims,
          journal,
          authority: {
            authorize: async () => (allowed ? 'allowed' : 'grant_denied'),
            accept: async () => 'allowed'
          }
        })
        return { fixture, write, read, invalid, failure, stage, journal }
      }
      const input = (
        id: string,
        operation: RegisteredOperation,
        targetPin: OperationStageInput['targetPin'],
        inputs: OperationStageInput['inputs']
      ): OperationStageInput => ({
        invocation: {
          ...host,
          projectId: 'fixture-project',
          runId: 'fixture-run',
          visitId: `visit-${id}`,
          invocationId: `invocation-${id}`,
          effectId: `effect-${id}`,
          attemptId: `attempt-${id}`,
          requestId: `request-${id}`,
          idempotencyKey: `key-${id}`,
          runRevision: 1,
          definitionDigest: 'a'.repeat(64),
          sourceDigest: 'b'.repeat(64),
          buildDigest: 'c'.repeat(64)
        },
        operation: {
          id: operation.manifest.body.id,
          revision: operation.manifest.body.revision,
          digest: operation.manifest.digest
        },
        targetPin,
        inputs
      })
      const first = start(true)
      const request = input('write', first.write, first.fixture.target('r1'), {
        reportId: 'r1',
        text: 'ok'
      })
      const pending = await first.stage.execute(request)
      assert.equal(pending.disposition, 'transport_failure')
      assert.equal(pending.effect.state, 'unknown')
      assert.equal(operationStageDecision(pending).state, 'hold')
      assert.equal(first.fixture.target('r1').expected.kind, 'existing')
      assert.equal(deliveries, 1)
      db.close()

      db = new Database(dbPath)
      const resumed = start(false)
      const scope: OperationScope = {
        ...host,
        runId: 'fixture-run',
        projectId: 'fixture-project',
        invocationId: 'invocation-write',
        effectId: 'effect-write'
      }
      await assert.rejects(
        resumed.stage.execute({ ...request, inputs: { ...request.inputs, text: 'changed' } }),
        /operation_request_conflict/
      )
      assert.equal((await resumed.stage.execute(request)).effect.state, 'unknown')
      const reconciled = await resumed.stage.reconcile(scope)
      assert.equal(reconciled?.disposition, 'accepted')
      assert.equal(reconciled?.effect.state, 'applied')
      assert.equal(reconciled?.effect.observation?.postconditions.ownedReportReadback, true)
      assert.equal(reconciled?.identity.requestText, pending.identity.requestText)
      assert.equal(reconciled?.identity.payloadDigest, pending.identity.payloadDigest)
      assert.deepEqual(reconciled?.acceptance?.output, { reportId: 'r1' })
      assert.deepEqual(await resumed.stage.execute(request), reconciled)
      assert.equal(deliveries, 1)

      const stale = await resumed.stage.execute(
        input('stale', resumed.write, request.targetPin, request.inputs)
      )
      assert.equal(stale.disposition, 'blocked')
      assert.equal(stale.reason, 'target_changed')
      assert.equal(stale.effect.state, 'not_applied')

      const target = resumed.fixture.target('r1')
      const readback = await resumed.stage.execute(
        input('read', resumed.read, target, { reportId: 'r1' })
      )
      assert.equal(readback.disposition, 'accepted')
      assert.equal(readback.effect.state, 'not_applied')
      assert.equal(
        readback.effect.observation?.observedContentDigest,
        reconciled?.effect.observation?.observedContentDigest
      )
      const invalid = await resumed.stage.execute(
        input('invalid', resumed.invalid, target, { reportId: 'r1' })
      )
      assert.equal(invalid.disposition, 'invalid_result')
      assert.equal(invalid.effect.state, 'not_applied')
      const failure = await resumed.stage.execute(
        input('failure', resumed.failure, target, { reportId: 'r1' })
      )
      assert.equal(failure.disposition, 'execution_failed')
      assert.equal(failure.execution?.exitCode, 17)
      const missing = await resumed.stage.execute(
        input('missing', resumed.read, resumed.fixture.target('r2'), { reportId: 'r2' })
      )
      assert.equal(missing.disposition, 'postcondition_failed')
      allowed = false
      const denied = input('denied', resumed.write, resumed.fixture.target('r3'), {
        reportId: 'r3',
        text: 'no'
      })
      await assert.rejects(resumed.stage.execute(denied), /grant_denied/)
      assert.equal(resumed.journal.read(denied.invocation.effectId), undefined)
      assert.equal(resumed.fixture.target('r3').expected.kind, 'absent')
      assert.equal(deliveries, 1)
      const facts = resumed.journal.facts('fixture-run', 0, 256).map(({ fact }) => fact)
      assert.ok(
        facts.some(
          ({ payload }) =>
            payload.state === 'unknown' && payload.disposition === 'transport_failure'
        )
      )
      assert.ok(
        facts.some(
          ({ payload }) => payload.state === 'applied' && payload.disposition === 'accepted'
        )
      )
    } finally {
      db.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
  30_000
)
