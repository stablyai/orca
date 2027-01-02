// The desktop without a window: its own SSH connection, tunnel, environment store, status owner and shared control
// connection, wired as saved-runtime-environments.ts wires them. Commands come on stdin, one per line.
import { logged } from './sent'
import { loadCachedStagedHelperPolicy } from '../../src/main/bun-runtime/bun-aot-staged-rollout'
import { startLinuxServerSelection } from '../../src/main/bun-runtime/linux-server-selection'
import {
  downloadBunLinuxServer,
  findBunLinuxServer
} from '../../src/main/orcad/bun-linux-server/bun-linux-server-delivery'
import { materializeOrcadArtifact } from '../../src/main/orcad/artifact-slots/orcad-artifact-materializer'
import { slotVersion } from '../../src/main/managed-server/lifecycle/orcad-bun-offer'
import { wakeManagedOrcadUnlessCrashLooping } from '../../src/main/managed-server/lifecycle/orcad-managed-crash-loop'
import { isOrcadLaunchFailure } from '../../src/main/managed-server/activation/orcad-launch-failure'
import { getRemoteHostPlatform } from '../../src/main/ssh/remote-host/ssh-remote-platform'
import { setAppEnvironment } from '../../src/shared/app-lifecycle/app-environment'
import { createInterface } from 'node:readline'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
  console[level] = (...args: unknown[]) => {
    const text = plain(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '))
    say('console', { level, text })
    logged(text)
  }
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
const appVersion = process.env.PROBE_APP_VERSION
const registry = {
  getSshTarget: (id: string) => (id === target.id ? target : undefined),
  getSshTargets: () => [target],
  getSettings: () => ({ experimentalBunAotRuntime: appVersion !== undefined }),
  // Only what a Stop releases on this computer afterwards.
  parts: { sshTargets: { updateSshTarget: () => target } },
  flushPendingOrThrowAsync: async () => {}
}

async function main(): Promise<void> {
  mkdirSync(data, { recursive: true })
  setAppEnvironment({
    getPath: () => data,
    getAppPath: () => data,
    getVersion: () => appVersion ?? '1.4.329',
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
  // A desktop that carries both servers, so it can install damaged files again.
  if (appVersion) {
    writeFileSync(
      join(data, 'bun-aot-staged-helpers-policy-stable.json'),
      JSON.stringify({
        revision: 1,
        helpers: {
          'linux-server-v2': { rolloutPercent: 100 },
          'linux-server-arm64-v2': { rolloutPercent: 100 }
        }
      })
    )
    await loadCachedStagedHelperPolicy(data, appVersion)
    startLinuxServerSelection({
      store: registry as never,
      userDataPath: data,
      appVersion,
      isAdmittedByRollout: () => true
    })
    const arch = process.arch === 'arm64' ? 'linux-arm64-glibc' : 'linux-x64-glibc'
    await downloadBunLinuxServer(arch)
    say('carries', {
      bun: (await findBunLinuxServer(arch))?.version,
      node: await slotVersion(await materializeOrcadArtifact(arch))
    })
  }
  // Only the product's start step, once: what it says is this desktop's answer.
  if (process.env.PROBE_ONE_START) {
    const conn = await manager.connect(target as never)
    say('desktop-up')
    const answer = await wakeManagedOrcadUnlessCrashLooping(ENV, user, {
      conn,
      host: getRemoteHostPlatform(process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64'),
      remoteHome: `/home/${user}`,
      nodePath: '/nonexistent/node',
      userDataDir: process.env.PROBE_DATA ?? '',
      bindHost: '127.0.0.1',
      port: Number(serverPort)
    } as never).then(
      (w) => ({ outcome: w.outcome }),
      (error: unknown) => ({
        outcome: 'threw',
        name: (error as Error).name,
        startFailure: isOrcadLaunchFailure(error),
        text: plain(String(error))
      })
    )
    say('one-start', answer)
    await new Promise((resolve) => setTimeout(resolve, 600_000))
  }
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
