// A teammate's terminal beside the owner's open window: the terminal layer's raw channels to the
// renderer (output, spawn, exit, its requests) never carry it, by the window guard's rule; the
// owner's terminals' go as before. Real runtime, real PTY delivery session.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createPtyIpcSession, type PtyRendererDelivery } from '../../ipc/pty/session'
import { wirePtyIpcSession } from '../../ipc/pty/delivery/wire-session'
import { bothTerminals } from './teammate-terminals.test-support'
import { rig, settleTeammateRig } from './teammate-tabs.test-support'
import { ownerWindowProbe } from './owner-window-probe.test-support'

afterEach(settleTeammateRig)

/** The owner's renderer as the PTY layer reaches it: every channel it is sent, by terminal. */
function ownersRenderer() {
  const sent: string[] = []
  const window = {
    isDestroyed: () => false,
    isFocused: () => true,
    isVisible: () => true,
    isMinimized: () => false,
    webContents: {
      id: 1,
      isDestroyed: () => false,
      send: (channel: string, payload: { id?: string; ptyId?: string }) =>
        sent.push(`${channel} ${payload.id ?? payload.ptyId}`),
      on: () => {},
      removeListener: () => {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delivery reads only these members.
  const session = createPtyIpcSession({ mainWindow: window as unknown as PtyRendererDelivery })
  wirePtyIpcSession(session)
  session.ptyWindowHolders.getDefaultSlot()!.dispatcherReady = true
  return { session, sent }
}

async function deliver(session: ReturnType<typeof ownersRenderer>['session'], ptyId: string) {
  session.sendPtySpawnedToRenderer(ptyId)
  session.acceptPtyDataForRenderer({ id: ptyId, data: 'hello\r\n' }, 7)
  session.flushPendingData()
  session.sendModelRestoreNeededMarker(ptyId, 'hidden-drop', 7)
  session.sendPtyExitToRenderer({ id: ptyId, code: 0 })
}

it("sends the owner's renderer nothing of a teammate's terminal, and the owner's terminal as before", async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home)
  try {
    const owner = ownersRenderer()
    await deliver(owner.session, owners.ptyId)
    const teammate = ownersRenderer()
    await deliver(teammate.session, mates.ptyId)
    expect(await teammate.session.requestSerializedBuffer(mates.ptyId)).toBeNull()

    expect(teammate.sent).toEqual([])
    expect(owner.sent).toEqual([
      `pty:spawned ${owners.ptyId}`,
      `pty:data ${owners.ptyId}`,
      `pty:modelRestoreNeeded ${owners.ptyId}`,
      `pty:exit ${owners.ptyId}`
    ])
  } finally {
    probe.close()
  }
})

it("knows a teammate's terminal by its id once its record is gone, and with no window guard", async () => {
  const r = await rig()
  const { mates } = await bothTerminals(r)
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home)
  const teammate = ownersRenderer()
  try {
    const records = r.runtime['ptysById']
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's record table is a Map.
    ;(records as Map<string, unknown>).delete(mates.ptyId)
    await deliver(teammate.session, mates.ptyId)
  } finally {
    probe.close()
  }
  await deliver(teammate.session, mates.ptyId)
  expect(teammate.sent).toEqual([])
})

it("knows a teammate's terminal by its record, whatever its id names", async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home)
  const teammate = ownersRenderer()
  try {
    const filed = r.runtime['ptysById'].get(mates.ptyId)!.worktreeId
    Object.assign(r.runtime['ptysById'].get(owners.ptyId)!, { worktreeId: filed })
    await deliver(teammate.session, owners.ptyId)
    expect(teammate.sent).toEqual([])
  } finally {
    probe.close()
  }
})

it('puts every raw terminal channel main sends the window behind the guard', () => {
  // The one channel that names no terminal: a delivery resync of the whole stream.
  const HOST_WIDE = new Set(['pty:requestDeliveryResync'])
  // Sent only for what one gated entry let through: accepted output, and an exit it delivers.
  const GATED_AT_ENTRY: Record<string, string> = {
    'ipc/pty/delivery/payload.ts pty:data': 'export function acceptPtyDataForRenderer(',
    'ipc/pty/delivery/exit.ts pty:exit': 'export function sendPtyExitToRenderer('
  }
  const main = join(__dirname, '../..')
  const sources = readdirSync(main, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.includes('.test'))
    .map((file) => ({
      file: file.replaceAll('\\', '/'),
      source: readFileSync(join(main, file), 'utf8')
    }))
  // From a function's head to the end of `before`: where its gate must be.
  const enclosing = (source: string, before: number, head = 'function ') =>
    source.slice(source.lastIndexOf(head, before), before)
  const gated = (source: string, at: number) => enclosing(source, at).includes('windowHearsPty(')
  const unguarded = sources.flatMap(({ file, source }) =>
    [...source.matchAll(/\.send\('(pty:[^']+)'/g)]
      .filter((match) => !HOST_WIDE.has(match[1]!) && !gated(source, match.index))
      .filter((match) => {
        const entry = GATED_AT_ENTRY[`${file} ${match[1]}`]
        const owner = entry && sources.find((candidate) => candidate.source.includes(entry))
        if (!owner) {
          return true
        }
        const start = owner.source.indexOf(entry)
        return !gated(owner.source, owner.source.indexOf('\n}\n', start))
      })
      .map((match) => `${file} ${match[1]}`)
  )
  expect(unguarded).toEqual([])
})
