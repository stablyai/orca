import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { OperationDataCodec } from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import {
  PipelineWebFixtureInput,
  PipelineWebFixtureResult
} from '../../../../shared/pipelines/v3/pipeline-web-fixture'
import { isOperationObject, type OperationClaimPort } from './pipeline-operation-contract'
import { PipelineOperationJournal } from './pipeline-operation-journal'
import { PipelineOperationRegistry } from './pipeline-operation-registry'
import { PipelineOperationStage } from './pipeline-operation-stage'
import { PipelineResourceComponent } from './pipeline-resource-component'
import {
  cleanupPipelineWebFixtureReport,
  executePipelineWebFixture,
  projectPipelineWebFixtureReport
} from './pipeline-web-fixture-entry'
import { registerPipelineWebFixtureOperation } from './pipeline-web-fixture-operation'

const require = createRequire(import.meta.url)
const chromiumPath = process.env.ORCA_WEB_FIXTURE_CHROMIUM

const codec: OperationDataCodec = {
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
  decode: JSON.parse,
  validateSchema: (schema) => {
    assert.equal(schema.type, 'object')
  },
  validateValue: (schema, value) => {
    const properties = schema.properties
    const validator =
      isOperationObject(properties) && Object.hasOwn(properties, 'report')
        ? PipelineWebFixtureResult
        : PipelineWebFixtureInput
    validator.parse(value)
  }
}

async function pinnedFile(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return { path, sha256: hash.digest('hex') }
}

test.skipIf(!chromiumPath || process.platform === 'win32')(
  'binds assertions to the live fixture build and reopens exact report and cleanup receipts',
  async () => {
    assert.ok(chromiumPath)
    const [node, runner, vite, playwright, chromium] = await Promise.all([
      pinnedFile(process.execPath),
      pinnedFile(resolve('config/scripts/pipeline-fixtures/web-fixture-runner.mjs')),
      pinnedFile(require.resolve('vite')),
      pinnedFile(require.resolve('playwright-core')),
      pinnedFile(chromiumPath)
    ])
    const root = await mkdtemp(join(tmpdir(), 'orca-web-fixture-smoke-'))
    const dbPath = join(root, 'pipeline.sqlite')
    const folder = join(root, 'workspace')
    const workspace = {
      id: 'fixture-folder',
      instanceId: 'fixture-workspace-instance',
      projectId: 'fixture-project',
      path: folder,
      hostId: 'local',
      kind: 'folder' as const
    }
    await mkdir(folder)
    let db = new Database(dbPath)
    try {
      const open = (loseReply: boolean) => {
        const store = new PipelineResourceComponent(db)
        const journal = new PipelineOperationJournal(db, codec)
        const claims: OperationClaimPort = {
          acquire: async (owner, target) => {
            assert.equal(target.namespace, 'fixture.report')
            return store.reports.acquire(owner, target)
          },
          verify: async (claim) => store.reports.verify(claim),
          release: async (claim, outcome) => store.reports.release(claim, outcome),
          lookup: async (owner, target) => {
            const found = store.journal.preflight(owner, target)
            return found?.code === 'acquired' ? found.claim : undefined
          }
        }
        const reports = {
          observe: async (...args: Parameters<typeof store.reports.observe>) =>
            store.reports.observe(...args),
          acquire: async (...args: Parameters<typeof store.reports.acquire>) =>
            store.reports.acquire(...args),
          verify: claims.verify,
          release: claims.release,
          write: async (...args: Parameters<typeof store.reports.write>) => {
            const result = store.reports.write(...args)
            if (loseReply && result.code === 'applied') {
              throw new Error('reply_lost')
            }
            return result
          },
          receipt: async (...args: Parameters<typeof store.reports.receipt>) =>
            store.reports.receipt(...args),
          cleanup: async (...args: Parameters<typeof store.reports.cleanup>) =>
            store.reports.cleanup(...args),
          cleanupReceipt: async (...args: Parameters<typeof store.reports.cleanupReceipt>) =>
            store.reports.cleanupReceipt(...args)
        }
        const registered = registerPipelineWebFixtureOperation(
          {
            node: { ...node, installationId: 'smoke-installed-node' },
            runner,
            vite,
            playwright,
            chromium
          },
          codec,
          reports,
          journal
        )
        const { id, revision } = registered.manifest.body
        const operation = { id, revision, digest: registered.manifest.digest }
        const stage = new PipelineOperationStage({
          claims,
          journal,
          codec,
          registry: new PipelineOperationRegistry(codec, [registered]),
          authority: { authorize: async () => 'allowed', accept: async () => 'allowed' }
        })
        const execute = (scenario: PipelineWebFixtureInput['scenario']) =>
          executePipelineWebFixture(stage, {
            invocation: {
              hostId: workspace.hostId,
              projectId: workspace.projectId,
              workspaceInstanceId: workspace.instanceId,
              runId: scenario,
              visitId: 'fixture-visit',
              invocationId: 'fixture-invocation',
              effectId: `effect:${scenario}`,
              attemptId: 'fixture-attempt',
              requestId: 'fixture-request',
              idempotencyKey: `key:${scenario}`,
              definitionDigest: operation.digest,
              sourceDigest: runner.sha256,
              buildDigest: runner.sha256,
              runRevision: 1
            },
            operation,
            workspace,
            hostInstallationId: 'smoke-host',
            runtimeId: 'smoke-runtime',
            reportId: scenario,
            scenario
          })
        return { execute, reports, journal, stage, store }
      }
      const first = open(true)
      const lost = await first.execute('pass')
      assert.equal(lost.phase, 'applying', JSON.stringify(lost.execution))
      assert.equal(lost.effect.state, 'unknown')
      db.close()
      db = new Database(dbPath)
      const resumed = open(false)
      const recovered = await resumed.stage.reconcile(lost.identity.invocation)
      assert.ok(recovered?.acceptance)
      assert.equal(recovered.execution?.receiptId, lost.execution?.receiptId)
      await cleanupPipelineWebFixtureReport(recovered, resumed.reports, async () => {})
      const pass = await projectPipelineWebFixtureReport(recovered, resumed.reports)
      assert.deepEqual(pass.outcome, { outcome: 'pass', status: 'passed', reason: 'passed' })
      assert.equal(pass.reportCleanup?.state, 'removed')
      assert.deepEqual(pass.evidence?.report.cleanup, {
        endpointClosed: true,
        browserStopped: true,
        folderRemoved: true
      })
      assert.deepEqual(await resumed.execute('pass'), recovered)

      async function completed(scenario: PipelineWebFixtureInput['scenario']) {
        const receipt = await resumed.execute(scenario)
        await cleanupPipelineWebFixtureReport(receipt, resumed.reports, async () => {})
        const report = await projectPipelineWebFixtureReport(receipt, resumed.reports)
        assert.equal(report.reportCleanup?.state, 'removed', JSON.stringify(report))
        assert.ok(
          resumed.journal
            .facts(scenario, 0, 32)
            .some(({ fact }) => fact.payload.disposition === 'accepted')
        )
        return report
      }

      const fail = await completed('assertion-fail')
      assert.deepEqual(fail.outcome, {
        outcome: 'fail',
        status: 'failed',
        reason: 'assertion_failed'
      })
      assert.equal(fail.evidence?.report.buildDigest, pass.evidence?.report.buildDigest)
      assert.notEqual(fail.evidence?.report.profileId, pass.evidence?.report.profileId)
      assert.deepEqual(fail.evidence?.report.assertion, {
        expected: 'different-value',
        actual: 'fixture-ready'
      })

      const stale = await completed('stale-build')
      assert.deepEqual(stale.outcome, {
        outcome: 'skipped',
        status: 'blocked',
        reason: 'stale_build'
      })
      assert.ok(stale.evidence?.report.previousBuildDigest)
      assert.equal(
        stale.evidence.report.observedBuildDigest,
        stale.evidence.report.previousBuildDigest
      )
      assert.notEqual(stale.evidence.report.observedBuildDigest, stale.evidence.report.buildDigest)
      assert.equal(stale.evidence.report.assertion, undefined)

      const failedBuild = await completed('build-fail')
      assert.deepEqual(failedBuild.outcome, {
        outcome: 'fail',
        status: 'failed',
        reason: 'build_failed'
      })
      assert.ok(failedBuild.evidence?.report.previousBuildDigest)
      assert.equal(failedBuild.evidence.report.buildDigest, undefined)
      assert.equal(failedBuild.evidence.report.assertion, undefined)
      assert.ok(
        resumed.store.journal
          .facts('pass', 0, 32)
          .some(({ payload }) => payload.kind === 'cleanup' && payload.state === 'removed')
      )
    } finally {
      db.close()
      await rm(root, { recursive: true, force: true })
    }
  },
  90_000
)
