import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RuntimeClientCapabilities } from '../../callers/runtime-client-capabilities'
import type { DesktopMobileE2EEV2Session } from './mobile-e2ee-v2-desktop-session'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('../../../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => userData.dir
}))
vi.mock('../../../../../shared/app-lifecycle/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({ getVersion: () => '1.4.0' })
}))

beforeEach(() => {
  // A new process has not read the saved flags yet.
  vi.resetModules()
  vi.stubEnv('ORCA_DISABLE_MOBILE_PACED_FRAMES', '')
  userData.dir = mkdtempSync(join(tmpdir(), 'paced-frames-rollout-'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(userData.dir, { recursive: true, force: true })
})

/** A signed-in relay phone that reads parts; `sent` holds what each reply put on the wire. */
async function connectPhone() {
  const { MobileE2EEDesktopOutboundOwner } = await import('./mobile-e2ee-desktop-outbound-owner')
  const sent: ('whole' | 'part')[] = []
  const socket = {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: 0,
    send: (data: string | Buffer) => sent.push(typeof data === 'string' ? 'whole' : 'part')
  }
  const session = { sealText: (text: string) => text, sealBinary: (bytes: Uint8Array) => bytes }
  const capabilities = new RuntimeClientCapabilities()
  capabilities.replace(['transport.paced-frames.v1'])
  const owner = new MobileE2EEDesktopOutboundOwner(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner only reads these fields and sends.
    socket as unknown as WebSocket,
    () => false,
    () => {},
    capabilities,
    'relay'
  )
  const reply = (): void => {
    owner.enqueueV2(
      { kind: 'text', plaintext: '{"ok":true}' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sending only seals.
      session as unknown as DesktopMobileE2EEV2Session,
      'worktree.ps'
    )
  }
  return { sent, reply }
}

/** The owner starts the read itself; this waits for the same one. */
async function savedFlagsRead(): Promise<void> {
  await (await import('./mobile-paced-frames-rollout')).loadPacedFramesRollout()
}

it('sends no parts to a phone that signs in before a saved off switch is read', async () => {
  writeFileSync(join(userData.dir, 'rollout-flags.json'), '{"mobile-paced-frames":{"state":"off"}}')
  const phone = await connectPhone()
  phone.reply()
  await savedFlagsRead()
  phone.reply()
  expect(phone.sent).toEqual(['whole', 'whole'])
})

it.each([
  ['missing', null],
  ['corrupt', '{"mobile-paced']
])('starts sending parts once a %s flag file has been tried', async (_name, text) => {
  if (text !== null) {
    writeFileSync(join(userData.dir, 'rollout-flags.json'), text)
  }
  const phone = await connectPhone()
  phone.reply()
  await savedFlagsRead()
  phone.reply()
  expect(phone.sent).toEqual(['whole', 'part'])
})

it('sends no parts to a phone that connects after the served block turns them off', async () => {
  await savedFlagsRead()
  const rollout = await import('../../../../updater/rollout/rollout-flags')
  await rollout.recordRolloutPayload({
    rollout: { version: 1, flags: { 'mobile-paced-frames': { state: 'off' } } }
  })
  const phone = await connectPhone()
  phone.reply()
  expect(phone.sent).toEqual(['whole'])
})
