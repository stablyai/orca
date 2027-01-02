// One connect, or one click on Update, of one desktop with a given app version. Every step is the product's own.
// Usage: switch.cjs connect|update-with-copy|update|update-anyway|recheck <user> <pairing file> <server port> <local port> <data dir>
import { logged } from './sent'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setAppEnvironment } from '../../src/shared/app-lifecycle/app-environment'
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
import { SystemSshPortForwardProvider } from '../../src/main/ssh/port-forwarding/system-ssh-port-forward-provider'
import { managedServerUpdateDeps } from '../../src/main/ssh/host-server/managed-server-update-deps'
import { recheckFencedManagedServer } from '../../src/main/ssh/host-server/managed-server-fence-recheck'
import { verifyOrcadManagedServing } from '../../src/main/managed-server/lifecycle/orcad-managed-serving-verify'
import { ensureOrcadManagedTunnel } from '../../src/main/managed-server/lifecycle/orcad-managed-tunnel'
import { updateManagedOrcadEnvironment } from '../../src/main/managed-server/lifecycle/orcad-runtime-maintenance'
import { downloadBunLinuxServer } from '../../src/main/orcad/bun-linux-server/bun-linux-server-delivery'
import { bundledManagedOrcadVersion } from '../../src/main/managed-server/lifecycle/updates/orcad-managed-auto-update'
import {
  linuxServerSelection,
  startLinuxServerSelection
} from '../../src/main/bun-runtime/linux-server-selection'
import { loadCachedStagedHelperPolicy } from '../../src/main/bun-runtime/bun-aot-staged-rollout'
import { setMainTelemetryForwarder } from '../../src/main/telemetry/client'
import { sshHostServerRuntimeSchema } from '../../src/shared/telemetry/schemas/telemetry-ssh-host-server-event-schemas'
import { useInlineEnvironmentStoreForCli } from '../../src/shared/remote-runtime/host-store/runtime-environment-store-execution'
import { addManagedOrcadEnvironment } from '../../src/shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import { listEnvironments } from '../../src/shared/remote-runtime/host-store/runtime-environment-store'
import {
  encodePairingOffer,
  parsePairingCode
} from '../../src/shared/remote-runtime/pairing/pairing'

const [action, user, pairingFile, serverPort, localPort, data] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
  string
]
const say = (kind: string, more: object = {}): void =>
  void process.stdout.write(`${JSON.stringify({ t: Date.now() / 1000, kind, ...more })}\n`)
const homeless = (text: string): string => text.replaceAll(`/home/${user}`, '~')
const plain = (text: string): string => homeless(text).slice(0, 600)
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]) => {
    const text = plain(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '))
    say('console', { text })
    logged(text)
  }
}
const ENV = process.env.PROBE_ENV ?? '11111111-2222-4333-8444-555555555555'
const appVersion = process.env.PROBE_APP_VERSION ?? ''
const arch = process.arch === 'arm64' ? 'linux-arm64-glibc' : 'linux-x64-glibc'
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
  getSettings: () => ({ experimentalBunAotRuntime: true }),
  parts: { sshTargets: { updateSshTarget: () => target } },
  flushPendingOrThrowAsync: async () => {}
}

async function main(): Promise<void> {
  mkdirSync(data, { recursive: true })
  setAppEnvironment({
    getPath: () => data,
    getAppPath: () => data,
    getVersion: () => appVersion,
    isPackaged: () => true,
    onWillQuit: () => {},
    exit: (code) => process.exit(code),
    getAppMetrics: () => []
  })
  // oxlint-disable-next-line react-hooks/rules-of-hooks -- SAFETY: a plain function, no React here.
  useInlineEnvironmentStoreForCli()
  const manager = new SshConnectionManager({ onStateChange: () => {} })
  setSshTargetRegistryStore(new SshConnectionStore(registry as never))
  setConnectionManager(manager)
  setPortForwardManager(
    new SshPortForwardManager({}, [
      new Ssh2PortForwardProvider(),
      new SystemSshPortForwardProvider()
    ])
  )
  setSshConnectionManagerResolver(() => manager)
  // The switch is on through the app's own policy file, as a raised rollout would have it.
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
  // What telemetry would send, kept here and checked against its own schema.
  let prepared = false
  setMainTelemetryForwarder(async (name, props) => {
    if (name === 'ssh_host_server_runtime') {
      const fits = sshHostServerRuntimeSchema.safeParse(props)
      say('event', { props, fits: fits.success })
      prepared ||= ['installed', 'skipped'].includes(String((props as { phase?: string }).phase))
    }
    return true
  })
  if (!(await listEnvironments(data)).some((entry) => entry.id === ENV)) {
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
  }
  const connection = await manager.connect(target as never)
  say('desktop', {
    appVersion,
    selection: linuxServerSelection(arch),
    systemSsh: connection.usesSystemSshTransport(),
    bundled: await bundledManagedOrcadVersion(arch)
  })
  await ensureOrcadManagedTunnel(data, ENV)
  say('serving', { state: (await verifyOrcadManagedServing(data, ENV)).state })
  if (action === 'connect') {
    const outcome = await managedServerUpdateDeps(data).autoUpdate(ENV, {
      failedBefore: () => false,
      onUpdating: () => say('updating')
    })
    say('outcome', { outcome: JSON.parse(homeless(JSON.stringify(outcome))) })
    // The Bun server is put beside the Node one in the background; a desktop stays open for that.
    for (const until = Date.now() + 15_000; !prepared && Date.now() < until;) {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    if (process.env.PROBE_WAIT_INSTALL && !prepared) {
      for (const until = Date.now() + 240_000; !prepared && Date.now() < until;) {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    // The pair is written just before the event.
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  } else if (action === 'recheck') {
    // What the app does 45 s after a connect that found an update unfinished.
    const result = await recheckFencedManagedServer(target as never, ENV, {
      ...managedServerUpdateDeps(data),
      ensureServing: (id) => verifyOrcadManagedServing(data, id)
    } as never)
    say('outcome', { outcome: JSON.parse(homeless(JSON.stringify(result))) })
  } else {
    if (action === 'update-with-copy') {
      // As on a desktop that fetched the Bun server for another host.
      await downloadBunLinuxServer(arch)
    }
    const result = await updateManagedOrcadEnvironment(data, {
      selector: ENV,
      // Open terminals hold an update back until the user insists.
      force: action === 'update-anyway'
    })
    say('outcome', { outcome: JSON.parse(homeless(JSON.stringify(result))) })
  }
  say('done')
  setTimeout(() => process.exit(0), 3_000).unref()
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
