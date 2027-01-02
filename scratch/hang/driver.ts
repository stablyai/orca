// Runs the product's own code over a real SSH connection. Nothing here repeats its detection logic.
import { SshConnection } from '../../src/main/ssh/connection/ssh-connection'
import { execCommand } from '../../src/main/ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../src/main/ssh/remote-host/ssh-remote-platform'
import { findHungUnpublishedServer } from '../../src/main/managed-server/lifecycle/orcad-never-published-server'
import { findHungUnpublishedServer as findHungBefore } from './check-before'
import { wakeManagedOrcadUnlessCrashLooping } from '../../src/main/managed-server/lifecycle/orcad-managed-crash-loop'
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

const [command, user, home, bun, node, ...rest] = process.argv.slice(2)
const port = Number(process.env.PROBE_SSH_PORT ?? 22)
const conn = new SshConnection(
  {
    id: `probe-${user}`,
    label: user,
    host: '127.0.0.1',
    port,
    username: user,
    identityFile: process.env.PROBE_KEY,
    identitiesOnly: true
  },
  { onStateChange: () => {} }
)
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

async function run(): Promise<void> {
  if (command === 'pair') {
    await writeOrcadActivationRecord(
      options,
      withActivatedVersion(emptyOrcadActivationRecord(), bun, null, new Date(), '1.4.329')
    )
    const paired = await recordOrcadRuntimePair(options, { bun, node, bunRuntime: '1.5.0' })
    say({ paired, active: (await readOrcadActivationRecord(options)).active })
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
    // The desktop asks a silent host again after 5 s at the earliest (VERDICT_REUSE_MS).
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
      await new Promise((resolve) => setTimeout(resolve, Number(rest[1] ?? 0)))
    }
    say({ wakes })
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
