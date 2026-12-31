import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { isRuntimeServerTooOld } from '#shared/execution-host/runtime-execution-host-health'
import { verifyRemotePairingRuntimeStatus } from '#shared/remote-runtime/pairing/remote-pairing-verification'
import { evaluateRuntimeStatusCompat } from '#shared/remote-runtime/protocol/protocol-compat'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { botShareScopedView } from '../../bots/team-share/bot-share-scoped-view'
import {
  newSharedBotHostEntry,
  SharedBotHostStore
} from '../../bots/shared-with-me/shared-bot-host-store'
import { OrcaRuntimeService } from '../orca-runtime'
import { partialRuntimeStore } from './test-context/runtime-store-partial-fixture'

/** What v1.4.2 answers to status.get. */
const V1_4_2 = {
  runtimeId: 'old',
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: 1,
  liveTabCount: 1,
  liveLeafCount: 1,
  protocolVersion: 2,
  minCompatibleMobileVersion: 2
} satisfies RuntimeStatus

const runtime = () => new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => [] }))
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a status off the wire may hold anything.
const verdict = (status: unknown) => evaluateRuntimeStatusCompat(status as RuntimeStatus)
const tooOld = { kind: 'blocked', reason: 'server-too-old' }

let dir: string | undefined
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true })
  }
})

it("accepts this version's status and every copy the app makes of it", async () => {
  const host = runtime()
  const status = host.parts.host.getStatus()
  const shared = botShareScopedView({
    runtime: host,
    callerScope: { kind: 'bot-share', botId: 'b', accountId: 'a' }
  })!['status.get'](status)
  dir = await mkdtemp(join(tmpdir(), 'orca-oldest-server-'))
  const entry = newSharedBotHostEntry({
    shareId: 's',
    botId: 'b',
    botName: 'Bot',
    ownerName: 'Owner'
  })
  const store = new SharedBotHostStore(dir)
  store.put(entry)
  store.keepStatus(entry.environmentId, { ...shared })
  await store.flushed()
  const reopened = new SharedBotHostStore(dir)
  await reopened.load()

  for (const copy of [
    status,
    JSON.parse(JSON.stringify(status)),
    shared,
    reopened.get('s')!.status
  ]) {
    expect(verdict(copy)).toMatchObject({ kind: 'ok' })
  }
  expect(verifyRemotePairingRuntimeStatus(status)).toMatchObject({ ok: true })
  expect(isRuntimeServerTooOld({ status, checkedAt: 1 })).toBe(false)
})

it('accepts a copy that lost any one version field', () => {
  const status = { ...runtime().parts.host.getStatus(), appVersion: '1.4.300' }
  for (const field of [
    'runtimeProtocolVersion',
    'protocolVersion',
    'minCompatibleRuntimeClientVersion',
    'minCompatibleMobileVersion',
    'capabilities',
    'appVersion'
  ]) {
    expect(verdict({ ...status, [field]: undefined }), field).toMatchObject({ kind: 'ok' })
  }
  expect(verdict({ runtimeId: 'r', capabilities: [] })).toMatchObject({ kind: 'ok' })
  expect(verdict({ ...V1_4_2, runtimeProtocolVersion: null })).toMatchObject({ kind: 'ok' })
})

it('refuses servers older than v1.4.3, which answers with the same protocol 2', () => {
  const v143 = {
    ...V1_4_2,
    runtimeProtocolVersion: 2,
    minCompatibleRuntimeClientVersion: 2,
    capabilities: ['runtime.status.compat.v1']
  }
  expect(verdict(v143)).toMatchObject({ kind: 'ok' })
  expect(verdict(V1_4_2)).toMatchObject(tooOld)
  expect(verdict({ ...v143, runtimeProtocolVersion: 1 })).toMatchObject(tooOld)
  expect(verifyRemotePairingRuntimeStatus(V1_4_2)).toMatchObject({
    ok: false,
    kind: 'protocol-incompatible'
  })
  expect(isRuntimeServerTooOld({ status: V1_4_2, checkedAt: 1 })).toBe(true)
  expect(isRuntimeServerTooOld({ status: null, checkedAt: 1 })).toBe(false)
})
