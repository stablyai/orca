// The desktop without a window: its own SSH connection, tunnel, environment store, status owner and shared control
// connection, wired as saved-runtime-environments.ts wires them. Commands come on stdin, one per line.
// oxlint-disable-next-line no-restricted-imports -- SAFETY: a lab script, never part of the app's start.
import { Client } from 'ssh2'
import { execFileSync } from 'node:child_process'
import { setAppEnvironment } from '../../src/shared/app-lifecycle/app-environment'
import type { Duplex } from 'node:stream'
import { createInterface } from 'node:readline'
import { readFileSync, mkdirSync } from 'node:fs'
import { SshConnectionManager } from '../../src/main/ssh/connection/ssh-connection-manager'
import { SshConnectionStore } from '../../src/main/ssh/targets/ssh-connection-store'
import {
  setSshConnectionManagerResolver,
  setSshTargetRegistryStore
} from '../../src/main/ssh/targets/ssh-target-registry'
import {
  setConnectionManager,
  setPortForwardManager
} from '../../src/main/ssh/application/ssh-application-context'
import { SshPortForwardManager } from '../../src/main/ssh/port-forwarding/ssh-port-forward'
import { Ssh2PortForwardProvider } from '../../src/main/ssh/port-forwarding/ssh2-port-forward-provider'
import { verifyOrcadManagedServing } from '../../src/main/managed-server/lifecycle/orcad-managed-serving-verify'
import { stopManagedOrcadEnvironment } from '../../src/main/managed-server/lifecycle/orcad-runtime-decommission'
import { ensureOrcadManagedTunnel } from '../../src/main/managed-server/lifecycle/orcad-managed-tunnel'
import { useInlineEnvironmentStoreForCli } from '../../src/shared/remote-runtime/host-store/runtime-environment-store-execution'
import { addManagedOrcadEnvironment } from '../../src/shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import {
  encodePairingOffer,
  parsePairingCode
} from '../../src/shared/remote-runtime/pairing/pairing'
import { setSharedControlSshTunnelPreparation } from '../../src/main/runtime/environments/connections/runtime-environment-shared-control-policy'
import { reopenSshTunnelBeforeControlDial } from '../../src/main/runtime/environments/managed-orcad/runtime-environment-control-tunnel'
import { getRuntimeEnvironmentStatusOwner } from '../../src/main/runtime/environments/connections/runtime-environment-request-connections'
import { onRuntimeEnvironmentStatusPublished } from '../../src/main/runtime/environments/status/runtime-environment-status-owner'
import { connectRuntimeEnvironmentStatus } from '../../src/main/runtime/environments/connectivity/runtime-environment-connect-status'
import { resolveEnvironment } from '../../src/shared/remote-runtime/host-store/runtime-environment-store'
import { callRuntimeEnvironment } from '../../src/main/runtime/environments/requests/runtime-environment-transport-routing'
import { subscribeRuntimeEnvironment } from '../../src/main/runtime/environments/requests/runtime-environment-subscription-routing'
import { installManagedOrcadStartStatus } from '../../src/main/runtime/environments/managed-orcad/runtime-environment-managed-tunnel'

const [user, pairingFile, serverPort, localPort, data] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string
]
const say = (kind: string, more: object = {}): void =>
  void process.stdout.write(`${JSON.stringify({ t: Date.now() / 1000, kind, ...more })}\n`)
const plain = (text: string): string => text.replaceAll(`/home/${user}`, '~').slice(0, 400)
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]) =>
    say('console', {
      level,
      text: plain(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '))
    })
}

// What this desktop sends over SSH, seen from outside the product: every command, and what the hung check answered.
// The product's wrapper, with its last step printing the command instead of running it.
const unwrapped = (sent: string): string => {
  const last = 'exec /bin/sh -c "$decoded"'
  return sent.includes(last)
    ? execFileSync('/bin/sh', ['-c', sent.replace(last, 'printf %s "$decoded"')], {
        encoding: 'utf8',
        maxBuffer: 1 << 24
      })
    : sent
}
type Exec = typeof Client.prototype.exec
const whatOf = (command: string): string =>
  command.includes('HUNG ')
    ? 'check'
    : command.includes('nohup')
      ? 'start'
      : /kill -(TERM|KILL)/u.test(command)
        ? 'kill'
        : command.includes('HOLDER_EXITED_OK')
          ? 'fence-taken-over'
          : command.includes('HOLDER_EXITED ')
            ? 'fence-asked'
            : 'other'
// Where this desktop stops itself, like a laptop that goes to sleep: before the first command under its new lock,
// before the command that starts the server, or right after that command has ended and before it waits for the port.
const pauseAt = process.env.PROBE_PAUSE
let holderAsked = false
let resumed = false
let firstAfter = false
const pause = (what: string, head: string): void => {
  say('paused-at', { point: pauseAt, what, head })
  process.kill(process.pid, 'SIGSTOP')
  resumed = true
  say('resumed')
}
type Sent = { what: string; held: boolean; at: number }
/** Called right before the command's text leaves this desktop. */
const sending = (command: string): Sent => {
  const label = command.replace(/^printf %s __ORCA_SSH_CAPTURE_BEGIN_\S* \S*\n/u, '')
  const what = whatOf(command)
  const isHolder = command.includes('orca-install-lock-holder') && command.includes('HOLDER_READY')
  const fenced = command.includes('.orca-fence-owner')
  const stop =
    !resumed &&
    ((pauseAt === 'lock' && holderAsked && !isHolder && fenced) ||
      (pauseAt === 'launch' && holderAsked && what === 'start'))
  const held = stop || (firstAfter && fenced)
  firstAfter &&= !held
  holderAsked ||= isHolder
  if (stop) {
    pause(what, plain(label).slice(0, 200))
  }
  const at = Date.now() / 1000
  say('exec', { what, held, head: what === 'other' ? plain(label).slice(0, 110) : undefined })
  return { what, held, at }
}
const exec = Client.prototype.exec as (...args: unknown[]) => Client
Client.prototype.exec = function (this: Client, ...args: unknown[]) {
  const command = unwrapped(String(args[0]))
  // A long command, such as the one that starts the server, goes over stdin once the channel is open.
  const overStdin = command.includes('orca-ssh-stdin-exec')
  let sent = overStdin ? null : sending(command)
  const done = args.at(-1)
  if (typeof done === 'function' && (overStdin || resumed || sent?.what !== 'other')) {
    // Only looks on as the bytes arrive: a 'data' listener here would start the stream before the product listens.
    args[args.length - 1] = (error: unknown, channel?: Duplex) => {
      let text = ''
      if (error) {
        say('exec-failed', { what: sent?.what, held: sent?.held, text: plain(String(error)) })
      }
      if (channel) {
        if (overStdin) {
          const end = channel.end as (...args: unknown[]) => Duplex
          channel.end = function (this: Duplex, ...rest: unknown[]) {
            if (!sent && rest[0]) {
              sent = sending(String(rest[0]))
            }
            return end.apply(this, rest)
          } as typeof channel.end
        }
        const push = channel.push
        channel.push = function (this: Duplex, chunk: unknown, ...more: []) {
          text += chunk ? String(chunk) : ''
          return push.call(this, chunk, ...more)
        }
        channel.on('close', () => {
          if (pauseAt === 'wait' && sent?.what === 'start' && !resumed) {
            firstAfter = true
            pause('start ended', '')
          }
          if (sent && (sent.what !== 'other' || resumed)) {
            say('exec-done', {
              what: sent.what,
              held: sent.held,
              lost: text.includes('__ORCAD_FENCE_LOST__'),
              began: sent.at,
              said:
                sent.what === 'check'
                  ? (/HUNG \d+ \d+|OTHER/u.exec(text)?.[0] ?? plain(text))
                  : sent.what === 'start'
                    ? text.length
                    : plain(text)
            })
          }
        })
      }
      done(error, channel)
    }
  }
  return exec.apply(this, args)
} as Exec
const connect = Client.prototype.connect
Client.prototype.connect = function (this: Client, ...args) {
  say('ssh-connect')
  return connect.apply(this, args)
}

const ENV = process.env.PROBE_ENV ?? '11111111-2222-4333-8444-555555555555'
const target = {
  id: `ssh-${user}`,
  label: user,
  host: '127.0.0.1',
  port: Number(process.env.PROBE_SSH_PORT ?? 22),
  username: user,
  identityFile: process.env.PROBE_KEY,
  identitiesOnly: true,
  generation: 1,
  orcadFence: { environmentId: ENV }
}
const registry = {
  getSshTarget: (id: string) => (id === target.id ? target : undefined),
  getSshTargets: () => [target],
  getSettings: () => ({}),
  // Only what a Stop releases on this computer afterwards.
  parts: { sshTargets: { updateSshTarget: () => target } },
  flushPendingOrThrowAsync: async () => {}
}

async function main(): Promise<void> {
  mkdirSync(data, { recursive: true })
  setAppEnvironment({
    getPath: () => data,
    getAppPath: () => data,
    getVersion: () => '1.4.329',
    isPackaged: () => true,
    onWillQuit: () => {},
    exit: (code) => process.exit(code),
    getAppMetrics: () => []
  })
  // oxlint-disable-next-line react-hooks/rules-of-hooks -- SAFETY: a plain function, no React here.
  useInlineEnvironmentStoreForCli()
  const manager = new SshConnectionManager({
    onStateChange: (_id, state) => say('ssh', { status: state.status })
  })
  setSshTargetRegistryStore(new SshConnectionStore(registry as never))
  setConnectionManager(manager)
  setPortForwardManager(new SshPortForwardManager({}, [new Ssh2PortForwardProvider()]))
  setSshConnectionManagerResolver(() => manager)
  setSharedControlSshTunnelPreparation((id) => reopenSshTunnelBeforeControlDial(data, id))
  installManagedOrcadStartStatus()
  const offer = parsePairingCode(readFileSync(pairingFile, 'utf8').trim())
  if (!offer) {
    throw new Error('probe: no pairing')
  }
  await addManagedOrcadEnvironment(data, {
    id: ENV,
    name: user,
    pairingCode: encodePairingOffer({ ...offer, endpoint: `ws://127.0.0.1:${localPort}` }),
    orcadDeployment: {
      sshTargetId: target.id,
      sshTargetGeneration: 1,
      localPort: Number(localPort),
      remotePort: Number(serverPort)
    }
  })
  let last = ''
  let followed = false
  onRuntimeEnvironmentStatusPublished((s) => {
    const now = `${s.verification}/${s.transport}`
    if (now !== last) {
      say('status', {
        verification: s.verification,
        transport: s.transport,
        reason: s.blockedReason
      })
      last = now
    }
    if (!followed && s.verification === 'verified') {
      followed = true
      // The stream an open window keeps, so the control connection redials as in the app.
      subscribeRuntimeEnvironment(data, ENV, 'runtime.clientEvents.subscribe', {}, 15_000, {
        onEvent: (e) => e.type !== 'binary' && say('stream', { type: e.type }),
        onClose: () => say('stream', { type: 'closed' })
      }).then(
        () => say('stream', { type: 'open' }),
        (error) => say('stream', { type: 'failed', text: plain(String(error)) })
      )
    }
  })
  const owner = await getRuntimeEnvironmentStatusOwner(data, ENV)
  owner.activate()
  say('desktop-up')
  for await (const line of createInterface({ input: process.stdin })) {
    if (line === 'quit') {
      break
    }
    const at = Date.now() / 1000
    // The two steps of the Connect button, once (ssh-host-server-on-connect-wiring.ts). Nothing else here starts a server.
    if (line === 'connect') {
      say('connect')
      void ensureOrcadManagedTunnel(data, ENV)
        .then(() => verifyOrcadManagedServing(data, ENV))
        .then(
          (serving) => say('connect-done', { began: at, ok: true, state: serving.state }),
          (error) => say('connect-done', { began: at, ok: false, code: plain(String(error)) })
        )
      continue
    }
    // "Stop server" in this desktop's settings.
    // The Connect button of the servers list (runtime-environment-connectivity-handlers.ts).
    if (line === 'click') {
      say('click')
      void resolveEnvironment(data, ENV)
        .then((environment) => connectRuntimeEnvironmentStatus(data, environment))
        .then(
          (r) => say('click-done', { began: at, ok: r.ok }),
          (error) => say('click-done', { began: at, ok: false, code: plain(String(error)) })
        )
      continue
    }
    if (line === 'stop') {
      say('stop')
      const policy = {
        isActiveEnvironment: () => false,
        retireLocalState: () => {},
        releaseHostTransport: async () => {}
      }
      void stopManagedOrcadEnvironment(data, { selector: ENV }, policy).then(
        (r) =>
          say('stop-done', {
            began: at,
            outcome: r.outcome,
            code: 'code' in r ? r.code : undefined,
            reason: 'reason' in r ? plain(r.reason) : undefined
          }),
        (error) =>
          say('stop-done', {
            began: at,
            outcome: 'threw',
            reason: plain(String((error as Error)?.stack ?? error))
          })
      )
      continue
    }
    say('request')
    void callRuntimeEnvironment(data, ENV, 'repo.list', {}, 15_000).then(
      (r) => say('answer', { began: at, ok: r.ok, code: r.ok ? undefined : r.error.code }),
      (error) => say('answer', { began: at, ok: false, code: plain(String(error)) })
    )
  }
  await manager.disconnectAll?.()
  process.exit(0)
}
process.on('unhandledRejection', (error) =>
  say('unhandled', { text: plain(String((error as Error)?.stack ?? error)) })
)
main().catch((error) => {
  say('fault', { text: plain(String((error as Error).stack ?? error)) })
  process.exit(3)
})
