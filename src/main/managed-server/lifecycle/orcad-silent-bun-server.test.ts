// Which silence may stop a Bun server: only silence on the port that server published.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEnvironmentFromPairingOffer } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { FakeOrcadHost } from '../activation/orcad-activation-host-test-harness'
import {
  emptyOrcadActivationRecord,
  parseOrcadActivationRecord,
  withActivatedVersion
} from '../activation/orcad-activation-record'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import type * as PreflightModule from '../install/orcad-remote-preflight'
import type * as ContextModule from '../install/orcad-remote-context'
import type * as InstallLockModule from '../install/remote-install-lock'
import { ensureManagedOrcadServing } from './orcad-managed-serving'

const BUN = '0.2.0+bb01bb01bb01'
const NODE = '0.2.0+cc01cc01cc01'
const PUBLISHED_PORT = 7777
const GUESSED_PORT = 6768

const remote = vi.hoisted((): { host: FakeOrcadHost | null; silentPorts: number[] } => ({
  host: null,
  silentPorts: []
}))
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) => {
    // Stands in for the host's own two-minute check of the port it was given.
    const asked = /host: .{0,9}127\.0\.0\.1.{0,9}, port: (\d+)/u.exec(command)?.[1]
    if (asked) {
      return remote.silentPorts.includes(Number(asked)) ? 'SILENT 9999' : 'ANSWERED'
    }
    const write = /printf %s '([\s\S]+)' > '[^']+' && \{ .+ mv -f '[^']+' '([^']+)'; \}$/u.exec(
      command
    )
    if (write?.[1] && write[2]) {
      remote.host?.write(write[2], write[1])
      return ''
    }
    return remote.host?.exec(command)
  }
}))
vi.mock('../install/remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    remote.host?.acquireFence(args[3])
  }
}))
vi.mock('../install/orcad-remote-preflight', async (original) => ({
  ...(await original<typeof PreflightModule>()),
  preflightInstalledOrcad: async () => ({})
}))
vi.mock('../install/orcad-remote-context', async (original) => ({
  ...(await original<typeof ContextModule>()),
  resolveOrcadRemoteContext: async (target: SshTarget, connection: OrcadHostTransport) => ({
    activationRecord: activationRecord(),
    serverTarget: 'linux-x64-glibc',
    connection,
    host: getRemoteHostPlatform('linux-x64'),
    remoteHome: '/home/u',
    userDataDir: '/home/u/.orca',
    target
  })
}))

function activationRecord() {
  const parsed = parseOrcadActivationRecord(remote.host?.record ?? null)
  return parsed.state === 'ok' ? parsed.record : emptyOrcadActivationRecord()
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const host = new FakeOrcadHost()
  host.record = JSON.stringify(
    withActivatedVersion(emptyOrcadActivationRecord(), BUN, null, new Date(0))
  )
  host.alive.add(BUN)
  host.pidFiles.add(BUN)
  host.runtimeFallback = JSON.stringify({
    schemaVersion: 1,
    pairs: [{ bun: BUN, node: NODE, bunRuntime: '1.5.0' }],
    crashes: [],
    failed: null
  })
  remote.host = host
})
afterEach(() => vi.restoreAllMocks())

async function checkThroughTunnelTo(environmentId: string, remotePort: number): Promise<void> {
  const target: SshTarget = { id: 'box', label: 'box', host: 'box', port: 22, username: 'u' }
  await ensureManagedOrcadServing({
    environment: {
      ...createEnvironmentFromPairingOffer({
        id: environmentId,
        name: 'box',
        now: 1,
        offer: { v: 2, endpoint: 'ws://127.0.0.1:41000', deviceToken: 't', publicKeyB64: 'k' }
      }),
      connectionDependency: 'ssh-tunnel',
      orcadDeployment: {
        sshTargetId: 'box',
        sshTargetGeneration: 1,
        localPort: 41_000,
        remotePort: GUESSED_PORT
      }
    },
    target,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated host answers every command.
    connection: { getConnectGeneration: () => 1, getTarget: () => target } as OrcadHostTransport,
    remotePort,
    probe: async () => false
  })
}

it('keeps a healthy Bun server when only the guessed port of its tunnel is silent', async () => {
  remote.silentPorts = [GUESSED_PORT]
  await checkThroughTunnelTo('guessed', GUESSED_PORT)
  expect(remote.host?.alive.has(BUN)).toBe(true)
  expect(remote.host?.activeVersion()).toBe(BUN)
})

it('moves to the Node server when the Bun server is silent on its own port', async () => {
  remote.silentPorts = [PUBLISHED_PORT]
  await checkThroughTunnelTo('own', PUBLISHED_PORT)
  expect(remote.host?.alive.has(BUN)).toBe(false)
  expect(remote.host?.activeVersion()).toBe(NODE)
})
