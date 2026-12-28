// Every way a Mac daemon start can end, through the real launcher, and the event it sends.
import { renameSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { getMacDaemonBundleRoot } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { prepareNodeStandbyCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle-preparation'
import { validate } from '../../../../src/main/telemetry/validator'
import {
  freshProfile,
  INSTALLED_VERSION,
  JIT_VERSION,
  launch,
  plantBrokenJitCopy,
  prepareCopy,
  profile,
  selectRuntime,
  stop
} from './launchd-proof-app'
import { check, launchdService, runtimeOf } from './macos-process-inspection'

type Props = Record<string, unknown>
const sent: Props[] = []
Reflect.set(globalThis, '__onTrack', (name: string, props: Props) => {
  if (name === 'mac_daemon_start') {
    sent.push(props)
  }
})
const root = (): string => getMacDaemonBundleRoot(profile.userData)

async function start(what: string, wanted: Props, runtime: 'node' | 'bun-jit', forked = false) {
  sent.length = 0
  const { session, readyMs } = await launch()
  for (let i = 0; i < 50 && !sent.length; i++) {
    await delay(100)
  }
  const [event = {}] = sent
  const { duration_ms: ms, ...rest } = event
  console.log(`[starts] ${what}: ${JSON.stringify(event)} launch ${readyMs} ms`)
  check(sent.length === 1, `${what}: one event (${sent.length})`)
  check(isDeepStrictEqual(rest, wanted), `${what}: it says what happened`)
  const checked = validate('mac_daemon_start', event)
  check(checked.ok, `${what}: the schema takes it`)
  check(
    typeof ms === 'number' && ms <= readyMs + 50 && ms > readyMs - 3000,
    `${what}: its duration is the start's (${ms} of ${readyMs})`
  )
  check(runtimeOf(session.pid) === runtime || forked, `${what}: runs on ${runtime}`)
  check(
    (launchdService(session.pid) === '') === forked,
    `${what}: ${forked ? 'forked' : 'launchd'}`
  )
  return session
}

export async function proveStartEvents(): Promise<void> {
  freshProfile('starts-node')
  profile.version = INSTALLED_VERSION
  selectRuntime('node')
  const node = { outcome: 'launchd', runtime: 'node' }
  await stop(await start('Node, new install', { ...node, node_copy: 'made' }, 'node'))
  await stop(
    await start('Node again', { ...node, node_copy: 'ready', first_after_update: false }, 'node')
  )
  profile.version = JIT_VERSION
  await stop(
    await start('Node, updated', { ...node, node_copy: 'ready', first_after_update: true }, 'node')
  )
  await prepareCopy('bun-jit')
  selectRuntime('bun-jit')
  await stop(
    await start('Bun', { outcome: 'launchd', runtime: 'bun', first_after_update: false }, 'bun-jit')
  )

  for (const kind of ['hangs', 'exits'] as const) {
    for (const copy of ['ready', 'made'] as const) {
      freshProfile(`starts-${kind}-${copy}`)
      await plantBrokenJitCopy(kind)
      if (copy === 'ready') {
        await prepareNodeStandbyCopy(root(), JIT_VERSION, AbortSignal.timeout(120_000))
      }
      selectRuntime('bun-jit')
      const after = { outcome: 'launchd', runtime: 'node_after_bun', node_copy: copy }
      await stop(await start(`Bun ${kind}, Node's copy ${copy}`, after, 'node'))
    }
  }

  freshProfile('starts-fork')
  selectRuntime('node')
  const session = await start(
    'Node, new install before a fork',
    { ...node, node_copy: 'made' },
    'node'
  )
  await stop(session)
  // A file where the copies belong, so launchd has nothing to start.
  renameSync(root(), `${root()}.moved`)
  writeFileSync(root(), '')
  const forked = {
    outcome: 'fork',
    reason: 'prepare-failed',
    runtime: 'node',
    node_copy: 'unfinished'
  }
  await stop(await start('fork', forked, 'node', true))
  console.log('[starts] done')
}
