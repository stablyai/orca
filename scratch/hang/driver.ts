// Runs the product's own code over a real SSH connection. Nothing here repeats its detection logic.
import { SshConnection } from '../../src/main/ssh/connection/ssh-connection'
import { execCommand } from '../../src/main/ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../src/main/ssh/remote-host/ssh-remote-platform'
import { findHungUnpublishedServer } from '../../src/main/managed-server/lifecycle/orcad-never-published-server'
import { findHungUnpublishedServer as findHungBefore } from './check-before'
import { wakeManagedOrcadUnlessCrashLooping } from '../../src/main/managed-server/lifecycle/orcad-managed-crash-loop'
import { ensureManagedOrcadServing } from '../../src/main/managed-server/lifecycle/orcad-managed-serving'
import { setManagedOrcadStartListener } from '../../src/main/managed-server/lifecycle/orcad-managed-start-listener'
import { RuntimeHostStatusOwner } from '../../src/shared/remote-runtime/host-status/runtime-host-status-owner'
import { runtimeHostStatusError } from '../../src/shared/remote-runtime/host-status/runtime-host-status'
import { sendRemoteRuntimeRequestOnSocket } from '../../src/shared/remote-runtime/requests/remote-runtime-request-socket'
import { pairedRuntimeConnectionFromOffer } from '../../src/shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../src/shared/remote-runtime/pairing/pairing'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../src/shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { leaveFailedBunServer } from '../../src/main/managed-server/lifecycle/orcad-bun-departure'
import { orcadLaunchCommand } from '../../src/main/managed-server/install/launch/orcad-remote-launch'
import { recordOrcadRuntimePair } from '../../src/main/managed-server/activation/orcad-runtime-fallback-store'
import {
  readOrcadActivationRecord,
  writeOrcadActivationRecord
} from '../../src/main/managed-server/activation/orcad-activation-record-store'
import {
  emptyOrcadActivationRecord,
  withActivatedVersion
} from '../../src/main/managed-server/activation/orcad-activation-record'

import { initialOrcadActivationAdmissionCommand } from '../../src/main/managed-server/activation/orcad-initial-activation-admission'
import { createOrcadActivationTransaction } from '../../src/main/managed-server/activation/orcad-activation-transaction-transitions'
import { writeOrcadActivationTransaction } from '../../src/main/managed-server/activation/orcad-activation-transaction-store'
import { decommissionRemoteOrcad } from '../../src/main/managed-server/install/orcad-remote-decommission'
import { withOrcadActivationLock } from '../../src/main/managed-server/activation/orcad-activation-lock'
import { readFileSync } from 'node:fs'
import { get } from 'node:http'

const [command, user, home, bun, node, ...rest] = process.argv.slice(2)
const port = Number(process.env.PROBE_SSH_PORT ?? 22)
const target = {
  id: `probe-${user}`,
  label: user,
  host: '127.0.0.1',
  port,
  username: user,
  identityFile: process.env.PROBE_KEY,
  identitiesOnly: true
}
const conn = new SshConnection(target, { onStateChange: () => {} })
const host = getRemoteHostPlatform(process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64')
const root = `${home}/.orca-remote`
const bunDir = `${root}/orcad-${bun}`
const nodeDir = `${root}/orcad-${node}`
const serverPort = Number(process.env.PROBE_SERVER_PORT ?? 0)
const options = {
  conn,
  host,
  remoteHome: home,
  nodePath: '/nonexistent/node',
  userDataDir: process.env.PROBE_DATA ?? `${home}/.orca-data`,
  bindHost: '127.0.0.1',
  port: serverPort
}
const say = (value: object): void => console.log(`RESULT ${JSON.stringify(value)}`)

/** The server the record names, if the live process it started has published and answers at its port. */
async function answering(): Promise<{ version: string; health: unknown; endpoint: string } | null> {
  const version = (await readOrcadActivationRecord(options)).active
  try {
    const slot = `${root}/orcad-${version}`
    const pid = readFileSync(`${slot}/.orcad-pid`, 'utf8').trim()
    const line = readFileSync(`${slot}/.orcad-readiness`, 'utf8')
      .split('\n')
      .find((l) => l.includes('orca_server_ready'))
    const ready = JSON.parse(line ?? 'null')
    if (!version || String(ready?.health?.pid) !== pid) {
      return null
    }
    const url = ready.boundEndpoint.replace(/^ws/u, 'http')
    const ok = await new Promise<boolean>((resolve) => {
      const request = get(url, { timeout: 5_000 }, (response) => {
        response.resume()
        resolve(true)
      })
      request.on('timeout', () => request.destroy())
      request.on('error', () => resolve(false))
    })
    return ok ? { version, health: ready.health, endpoint: ready.boundEndpoint } : null
  } catch {
    return null
  }
}

type Offer = NonNullable<ReturnType<typeof parsePairingCode>>
function keptPairing(file: string): Offer {
  const offer = parsePairingCode(readFileSync(file, 'utf8').trim())
  if (!offer) {
    throw new Error('probe: no pairing')
  }
  return offer
}

const signedIn = (offer: Offer, endpoint: string | undefined, signal?: AbortSignal) =>
  sendRemoteRuntimeRequestOnSocket<never>(
    pairedRuntimeConnectionFromOffer({ ...offer, endpoint: endpoint ?? 'ws://127.0.0.1:1' }),
    'status.get',
    undefined,
    15_000,
    undefined,
    undefined,
    signal,
    ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
  ).catch(runtimeHostStatusError)

/**
 * The desktop's own retry timer and its own "is it serving, else start it" step, with nobody clicking. Left out: the
 * tunnel and the window. The status request is the product's, signed in with the pairing of the first server, sent
 * straight to the published port. After the first good answer it is asked again for `holdMs`.
 */
async function client(limitMs: number, pairingFile: string, holdMs = 9_000): Promise<void> {
  const offer = keptPairing(pairingFile)
  const began = Date.now()
  const at = (): number => Math.round((Date.now() - began) / 100) / 10
  const tries: object[] = []
  const shown: object[] = []
  const answers: object[] = []
  let first: number | null = null
  const cards: object[] = []
  setManagedOrcadStartListener({
    starting: () => cards.push({ at: at(), card: 'starting' }),
    settled: (_target, _id, serving) => cards.push({ at: at(), card: serving }),
    answered: () => cards.push({ at: at(), card: 'answered' })
  })
  const environment = { id: 'probe', name: user } as never
  let up: Awaited<ReturnType<typeof answering>> = null
  const finished = Promise.withResolvers<void>()
  const owner = new RuntimeHostStatusOwner({
    environmentId: 'probe',
    pairingRevision: 1,
    request: async (signal) => {
      const started = at()
      const serving = await ensureManagedOrcadServing({
        environment,
        target: target as never,
        connection: conn,
        remotePort: serverPort,
        probe: async () => (await answering()) !== null
      })
      up = await answering()
      const detail = 'detail' in serving ? serving.detail.slice(0, 260) : undefined
      tries.push({ started, ended: at(), state: serving.state, detail, up: up?.version })
      const answer = await signedIn(offer, up?.endpoint, signal)
      answers.push({ at: at(), ok: answer.ok, code: answer.ok ? undefined : answer.error.code })
      return answer
    },
    verified: () => false,
    publish: (snapshot) => {
      shown.push({
        at: at(),
        verification: snapshot.verification,
        reason: snapshot.blockedReason,
        retired: snapshot.retired
      })
      if (snapshot.verification === 'verified') {
        first ??= at()
      }
      if (first !== null || snapshot.verification === 'blocked') {
        finished.resolve()
      }
    }
  })
  const limit = setTimeout(() => finished.resolve(), limitMs)
  owner.activate()
  await finished.promise
  clearTimeout(limit)
  const total = first
  for (const until = Date.now() + holdMs; first !== null && Date.now() < until;) {
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    await owner.refresh({ force: true })
  }
  // Closing the owner publishes "blocked, retired" by itself: that is this script, not the server.
  const seen = [...shown]
  owner.dispose()
  setManagedOrcadStartListener(null)
  say({ began, total, up, tries, answers, shown: seen, closing: shown.slice(seen.length), cards })
}

async function run(): Promise<void> {
  if (command === 'pair') {
    await writeOrcadActivationRecord(
      options,
      withActivatedVersion(
        emptyOrcadActivationRecord(),
        bun,
        null,
        new Date(),
        process.env.PROBE_APP_VERSION ?? '1.4.329'
      )
    )
    const paired = await recordOrcadRuntimePair(options, { bun, node, bunRuntime: '1.5.0' })
    say({ paired, active: (await readOrcadActivationRecord(options)).active })
  } else if (command === 'node-only') {
    await writeOrcadActivationRecord(
      options,
      withActivatedVersion(
        emptyOrcadActivationRecord(),
        node,
        null,
        new Date(),
        process.env.PROBE_APP_VERSION ?? ''
      )
    )
    say({ active: (await readOrcadActivationRecord(options)).active })
  } else if (command === 'launch') {
    let line = orcadLaunchCommand(host, {
      remoteInstallDir: bunDir,
      nodePath: options.nodePath,
      fullVersion: bun,
      userDataDir: options.userDataDir,
      bindHost: options.bindHost,
      port: serverPort,
      activationRoot: root
    })
    const [stdout] = rest
    if (stdout) {
      const before = `} > '.orcad-readiness' 2>>`
      if (line.split(before).length !== 2) {
        throw new Error('probe: launch command changed shape')
      }
      line = line.replace(before, () => `} > '${stdout}' 2>>`)
    }
    const prefix = process.env.PROBE_LAUNCH_PREFIX ?? ''
    say({ launched: await execCommand(conn, prefix + line, { timeoutMs: 120_000 }) })
  } else if (command === 'check') {
    // Both at once, so they judge the same server over the same two minutes.
    const ask = async (find: typeof findHungUnpublishedServer): Promise<object> => {
      const started = Date.now()
      try {
        const found = await find(options, bunDir, nodeDir, Number(process.env.PROBE_MIN_AGE ?? 180))
        return { answer: found ? 'HUNG' : 'OTHER', found, started, tookMs: Date.now() - started }
      } catch (error) {
        return {
          answer: 'ERROR',
          error: String(error).slice(0, 600),
          started,
          tookMs: Date.now() - started
        }
      }
    }
    const [now, before] = await Promise.all([ask(findHungUnpublishedServer), ask(findHungBefore)])
    say({ ...now, old: before })
  } else if (command === 'leave') {
    const started = Date.now()
    const left = await leaveFailedBunServer(options, { reason: 'probe: no answer', silent: true })
    say({
      left,
      active: (await readOrcadActivationRecord(options)).active,
      tookMs: Date.now() - started
    })
  } else if (command === 'wake') {
    // What the desktop does each time the host does not answer; its failure count lives in this process.
    const wakes: object[] = []
    for (let n = 0; n < Number(rest[0] ?? 1); n += 1) {
      const started = Date.now()
      const wake = await wakeManagedOrcadUnlessCrashLooping('probe', user, options).then(
        (w) => ({ outcome: w.outcome, health: 'readiness' in w ? w.readiness.health : undefined }),
        (error: unknown) => ({ outcome: 'threw', error: String(error).slice(0, 900) })
      )
      wakes.push({
        ...wake,
        started,
        tookMs: Date.now() - started,
        active: (await readOrcadActivationRecord(options)).active
      })
      if (wake.outcome === 'started') {
        break
      }
    }
    say({ wakes })
  } else if (command === 'activate') {
    const record = await readOrcadActivationRecord(options)
    const at = new Date()
    await writeOrcadActivationRecord(
      options,
      withActivatedVersion(record, rest[0] ?? '', record.active, at, '1.4.329')
    )
    say({ active: (await readOrcadActivationRecord(options)).active })
  } else if (command === 'decommission') {
    // What "Stop server" does, once its own count found no terminals.
    const record = await readOrcadActivationRecord(options)
    const census = { liveSessions: 0, liveRelays: 0 } as never
    const stopped = await decommissionRemoteOrcad({ ...options, record, census })
    say({ stopped, active: (await readOrcadActivationRecord(options)).active })
  } else if (command === 'client') {
    await client(Number(rest[0]) * 1000, rest[1] ?? '', Number(rest[2] ?? 9) * 1000)
  } else if (command === 'signin') {
    const up = await answering()
    const answer = await signedIn(keptPairing(rest[0] ?? ''), up?.endpoint)
    say({ version: up?.version, ok: answer.ok, code: answer.ok ? undefined : answer.error.code })
  } else if (command === 'owner') {
    // Who owns the profile, asked with the Bun server's built-in copy and with the script on Node.
    const line = (dir: string): string =>
      initialOrcadActivationAdmissionCommand(host, options.userDataDir, dir, options.nodePath)
    const commands = { bun: line(bunDir), node: line(nodeDir) }
    say({
      commands,
      bun: (await execCommand(conn, commands.bun, { wrapCommand: true })).trim(),
      node: (await execCommand(conn, commands.node, { wrapCommand: true })).trim()
    })
  } else if (command === 'journal') {
    // What an app update writes down before it touches the running server.
    const record = await readOrcadActivationRecord(options)
    await writeOrcadActivationTransaction(
      options,
      createOrcadActivationTransaction({
        transactionId: '11111111-2222-4333-8444-555555555555',
        candidateVersion: node,
        appVersion: '1.4.329',
        recordBefore: record,
        snapshotDirName: 'probe',
        now: new Date()
      })
    )
    say({ written: true })
  } else if (command === 'hold') {
    // Has the start lock for so many seconds and does nothing with it.
    const began = Date.now() / 1000
    const held = await withOrcadActivationLock(
      options,
      async () => {
        await new Promise((resolve) => setTimeout(resolve, Number(rest[0]) * 1000))
        return true
      },
      () => false
    )
    say({ held, began, ended: Date.now() / 1000 })
  } else if (command === 'exec') {
    say({ out: await execCommand(conn, rest.join(' ')) })
  } else {
    throw new Error(`probe: unknown command ${command}`)
  }
}

async function main(): Promise<void> {
  try {
    await conn.connect()
    say({ systemSsh: conn.usesSystemSshTransport() })
    await run()
    process.exitCode = 0
  } catch (error) {
    say({ answer: 'HARNESS_ERROR', error: String((error as Error).stack ?? error).slice(0, 1500) })
    process.exitCode = 3
  } finally {
    await conn.disconnect().catch(() => {})
    setTimeout(() => process.exit(), 500).unref()
  }
}
void main()
