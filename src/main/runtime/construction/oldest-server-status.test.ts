import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { isRuntimeServerTooOld } from '#shared/execution-host/runtime-execution-host-health'
import { verifyRemotePairingRuntimeStatus } from '#shared/remote-runtime/pairing/remote-pairing-verification'
import { evaluateRuntimeStatusCompat } from '#shared/remote-runtime/protocol/protocol-compat'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY } from '#shared/workspace-layout/published-layout/layout-intents-capability'
import { botShareScopedView } from '../../bots/team-share/bot-share-scoped-view'
import {
  newSharedBotHostEntry,
  SharedBotHostStore
} from '../../bots/shared-with-me/shared-bot-host-store'
import { OrcaRuntimeService } from '../orca-runtime'
import { darkSwitchRuntimeCapabilities } from './dark-switch-runtime-capabilities'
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

// Without this capability in every status, apps in use refuse this server for good.
const SIGN = 'agent-session.background-task-stop.v1'

it('always sends the capability that tells apps it is v1.4.200 or newer', () => {
  expect(runtime().parts.host.getStatus().capabilities).toContain(SIGN)
})

it('advertises layout.editorLifecycleTargets.v1 for separate paired split layouts', () => {
  expect(darkSwitchRuntimeCapabilities()).toContain(LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY)
  expect(runtime().parts.host.getStatus().capabilities).toContain(
    LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY
  )
})

/** What each release answers to status.get, cut to the fields the check reads. */
const release = (protocol: number, capabilities: string[], appVersion?: string) => ({
  ...V1_4_2,
  protocolVersion: protocol,
  runtimeProtocolVersion: protocol,
  minCompatibleRuntimeClientVersion: 2,
  capabilities,
  ...(appVersion ? { appVersion } : {})
})
const V1_4_3 = release(2, ['runtime.status.compat.v1', 'runtime.environments.v1'])
const V1_4_5 = release(3, ['runtime.status.compat.v1', 'runtime.environments.v1'])
const V1_4_199 = release(3, ['runtime.status.compat.v1', 'agent-session.rewind.v1'], '1.4.199')
const V1_4_200 = release(3, [...V1_4_199.capabilities, SIGN], '1.4.200')

it('refuses servers older than v1.4.200 and accepts it', () => {
  for (const status of [V1_4_2, V1_4_3, V1_4_5, V1_4_199]) {
    expect(verdict(status)).toMatchObject(tooOld)
    expect(isRuntimeServerTooOld({ status, checkedAt: 1 })).toBe(true)
    expect(verifyRemotePairingRuntimeStatus(status)).toMatchObject({
      ok: false,
      kind: 'protocol-incompatible'
    })
  }
  expect(verdict(V1_4_200)).toMatchObject({ kind: 'ok' })
  expect(isRuntimeServerTooOld({ status: null, checkedAt: 1 })).toBe(false)
})

it('never refuses a server over an incomplete status or its app version', () => {
  for (const capabilities of [undefined, null, 'x', [], ['agent-session.rewind.v1'], [SIGN]]) {
    expect(verdict({ ...V1_4_199, capabilities }), String(capabilities)).toMatchObject({
      kind: 'ok'
    })
  }
  for (const field of Object.keys(V1_4_200)) {
    expect(verdict({ ...V1_4_200, [field]: undefined }), field).toMatchObject({ kind: 'ok' })
  }
  expect(verdict({ ...V1_4_200, appVersion: '1.4.3' })).toMatchObject({ kind: 'ok' })
  expect(verdict({ runtimeId: 'r', graphStatus: 'ready', appVersion: '1' })).toMatchObject({
    kind: 'ok'
  })
})

it('says when the app can update the old server itself', () => {
  const capabilities = [...V1_4_199.capabilities, 'updater.remote-control.v1']
  const support = (automatic: boolean) => ({
    ...V1_4_199,
    capabilities,
    remoteUpdateSupport: { automatic }
  })
  expect(verdict(support(true))).toMatchObject({ ...tooOld, updatableFromHere: true })
  expect(verdict(support(false))).not.toHaveProperty('updatableFromHere')
})
