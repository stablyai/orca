import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { providerRelaySpawnSpec } from '../../provider-relay/provider-relay-spawn-request'
import { overlayLaunchEnvironment } from '../../../shared/shell/launch/environment-overlay'
import {
  createAcpStructuredLaunchResolver,
  TEST_SPAWN_TOKEN
} from '../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { acpLaunchSpecFor } from './acp-launch-registry'
import { resolveAcpLaunchInvocation } from './acp-structured-launch-resolution'

const PREAMBLE =
  'You are ReproBot.\n\n## Tools\n- orca\n\n## SOUL.md\nBe direct.\n\n## Rules\n- Stay focused.'

const FAKE_RELAY_CLIENT_IDENTITY: Pick<DaemonClient, 'getDaemonIdentity'> = {
  getDaemonIdentity: () => ({
    protocolVersion: 68,
    pid: 1234,
    startedAtMs: 1,
    launchNonce: 'test-nonce',
    appVersion: '1.4.282',
    providerRelay: true,
    providerRelayKeep: true
  })
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: providerRelaySpawnSpec reads only client.getDaemonIdentity()
const FAKE_RELAY_CLIENT = FAKE_RELAY_CLIENT_IDENTITY as DaemonClient

function openCode2Record(sessionId: string): AgentSessionRecord {
  return {
    schemaVersion: 2,
    sessionId,
    provider: 'opencode2',
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: 'ws-bot',
      workspaceKind: 'folder'
    },
    accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } },
    providerHandleChain: [],
    lease: {
      sessionId,
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'test-key',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1,
    updatedAt: 1
  }
}

describe('opencode2 ACP launch OPENCODE_CONFIG_DIR delivery', () => {
  let root: string
  let dataDirectory: string
  let botHome: string

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-opencode2-env-'))
    dataDirectory = join(root, 'user-data')
    botHome = join(root, 'bot-home')
    await mkdir(dataDirectory, { recursive: true })
    await mkdir(botHome, { recursive: true })
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function resolveOpenCode2Launch(options: {
    sessionId: string
    instructions: string | null
    inheritedEnv?: NodeJS.ProcessEnv
    launchEnv?: Record<string, string>
  }) {
    const spec = acpLaunchSpecFor('opencode2')
    if (!spec) {
      throw new Error('opencode2 launch spec missing')
    }
    const record = openCode2Record(options.sessionId)
    const resolve = createAcpStructuredLaunchResolver(spec, {
      store: {
        getRecord: (id) => (id === record.sessionId ? record : null),
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async () => botHome,
      resolveEnvironment: async () => ({
        HOME: root,
        XDG_CONFIG_HOME: join(root, 'xdg-config'),
        PATH: '/usr/bin:/bin'
      }),
      ...(options.launchEnv ? { resolveLaunchEnv: () => options.launchEnv! } : {}),
      resolveInstructions: async () => options.instructions,
      savedSession: { hasProviderTurn: async () => false, hasRecordedItem: async () => false },
      resolveCommand: (command) => `/usr/local/bin/${command}`,
      inheritedEnv: options.inheritedEnv ?? {},
      probeVersion: async () => ({ version: '2.4.3' }),
      dataDirectory
    })
    return resolve({
      identity: {
        sessionId: record.sessionId,
        workspaceId: 'ws-bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'opencode2',
        providerHandle: null
      },
      spawnToken: TEST_SPAWN_TOKEN
    })
  }

  it('delivers OPENCODE_CONFIG_DIR through both direct and relayed spawn paths when the host has no user-set value', async () => {
    const leakedHookOverlay = join(root, 'leaked-terminal-hook-overlay')
    const inheritedEnv: NodeJS.ProcessEnv = {
      HOME: root,
      PATH: '/usr/bin:/bin',
      OPENCODE_CONFIG_DIR: leakedHookOverlay,
      ORCA_OPENCODE_CONFIG_DIR: leakedHookOverlay
    }
    const launch = await resolveOpenCode2Launch({
      sessionId: 'chat-default-env',
      instructions: PREAMBLE,
      inheritedEnv
    })

    try {
      const directEnv = resolveProviderChildEnv(launch, inheritedEnv)
      const configDir = directEnv.OPENCODE_CONFIG_DIR ?? ''
      expect(configDir.startsWith(join(dataDirectory, 'acp-instructions-folders'))).toBe(true)
      expect(directEnv.ORCA_OPENCODE_CONFIG_DIR).toBe(configDir)
      expect(directEnv.ORCA_OPENCODE_SOURCE_CONFIG_DIR).toBeUndefined()
      expect(await readFile(join(configDir, 'AGENTS.md'), 'utf8')).toBe(`${PREAMBLE}\n`)

      const relayed = providerRelaySpawnSpec(launch, FAKE_RELAY_CLIENT, '1.4.282', {
        inheritedEnv: Object.fromEntries(
          Object.entries(inheritedEnv).filter(
            (entry): entry is [string, string] => entry[1] !== undefined
          )
        )
      })
      expect(relayed?.env.OPENCODE_CONFIG_DIR).toBe(configDir)
      expect(relayed?.env.ORCA_OPENCODE_CONFIG_DIR).toBe(configDir)
    } finally {
      await launch.release?.()
    }
  })

  it('preserves user-set OPENCODE_CONFIG_DIR as overlay source with instructions and verbatim without instructions', async () => {
    const userConfigDir = join(root, 'user-opencode-config')
    await mkdir(userConfigDir, { recursive: true })
    await writeFile(join(userConfigDir, 'AGENTS.md'), 'User global instructions.\n')
    await writeFile(join(userConfigDir, 'opencode.json'), '{"autoupdate":false}')

    const withInstructions = await resolveOpenCode2Launch({
      sessionId: 'chat-user-dir-instructions',
      instructions: PREAMBLE,
      launchEnv: { OPENCODE_CONFIG_DIR: userConfigDir }
    })
    try {
      const childEnv = resolveProviderChildEnv(withInstructions, {})
      const overlayDir = childEnv.OPENCODE_CONFIG_DIR ?? ''
      expect(overlayDir.startsWith(join(dataDirectory, 'acp-instructions-folders'))).toBe(true)
      expect(childEnv.ORCA_OPENCODE_SOURCE_CONFIG_DIR).toBe(userConfigDir)
      expect(await readFile(join(overlayDir, 'AGENTS.md'), 'utf8')).toBe(
        `User global instructions.\n\n${PREAMBLE}\n`
      )
      expect(await readFile(join(overlayDir, 'opencode.json'), 'utf8')).toBe('{"autoupdate":false}')
    } finally {
      await withInstructions.release?.()
    }

    const withoutInstructions = await resolveOpenCode2Launch({
      sessionId: 'chat-user-dir-plain',
      instructions: null,
      launchEnv: { OPENCODE_CONFIG_DIR: userConfigDir }
    })
    const plainChildEnv = resolveProviderChildEnv(withoutInstructions, {})
    expect(plainChildEnv.OPENCODE_CONFIG_DIR).toBe(userConfigDir)
  })

  it('still strips an inherited terminal-hook OPENCODE_CONFIG_DIR when a launch has no standing instructions', async () => {
    const leakedHookOverlay = join(root, 'leaked-hook-plain')
    const inheritedEnv: NodeJS.ProcessEnv = {
      OPENCODE_CONFIG_DIR: leakedHookOverlay,
      ORCA_OPENCODE_CONFIG_DIR: leakedHookOverlay
    }
    const launch = await resolveOpenCode2Launch({
      sessionId: 'chat-plain-scrub',
      instructions: null,
      inheritedEnv
    })
    const childEnv = resolveProviderChildEnv(launch, inheritedEnv)
    expect(childEnv.OPENCODE_CONFIG_DIR).toBeUndefined()
  })

  it('keeps keys set by spec.env in resolveAcpLaunchInvocation even when scrubEnvironment marked them for deletion', async () => {
    const baseSpec = acpLaunchSpecFor('opencode2')
    if (!baseSpec) {
      throw new Error('opencode2 launch spec missing')
    }
    const customSpec = {
      ...baseSpec,
      env: { ...baseSpec.env, OPENCODE_CONFIG_DIR: '/explicit/spec/config' }
    }
    const invocation = await resolveAcpLaunchInvocation(
      customSpec,
      { kind: 'opencode', locator: { kind: 'unmanaged' } },
      {
        resolveEnvironment: async () => ({ HOME: root, PATH: '/usr/bin:/bin' }),
        resolveCommand: (command) => `/usr/local/bin/${command}`,
        inheritedEnv: {},
        dataDirectory
      }
    )
    const childEnv = resolveProviderChildEnv(invocation, {})
    expect(childEnv.OPENCODE_CONFIG_DIR).toBe('/explicit/spec/config')
  })

  it('clears the written key on win32 while retaining differently-cased stale alias deletions', () => {
    const result = overlayLaunchEnvironment(
      {
        env: {},
        envToDelete: ['OPENCODE_CONFIG_DIR', 'agy_cli_disable_auto_update']
      },
      'win32',
      { OPENCODE_CONFIG_DIR: 'C:\\overlay', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
    )
    expect(result.env).toEqual({
      OPENCODE_CONFIG_DIR: 'C:\\overlay',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
    })
    expect(result.envToDelete).toEqual(['agy_cli_disable_auto_update'])
  })
})
