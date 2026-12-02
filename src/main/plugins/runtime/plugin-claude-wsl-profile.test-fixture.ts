import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import type { HostAccountLaunchEnv } from '../../../shared/agent-launch/startup/host-account-launch-env'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { syncClaudeProfileSettings } from '../../claude-accounts/profiles/setup/claude-profile-settings'
import { RuntimeAccountController } from '../../runtime/agent-session/environment/runtime-account-controller'
import { structuredAgentRuntimeRegistration } from '../../runtime/agent-session/installation/structured-agent-runtime-registrations'
import type { StructuredAgentAdapterContext } from '../../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { OrcaRuntimeWithStructuredSessionAccountHome } from '../../runtime/session-tabs/chat/structured-session-account-home'

export async function wslClaudeProfile(sessionId: string) {
  const folder = await mkdtemp(join(tmpdir(), 'orca-plugin-claude-profile-'))
  const distroSettings = join(folder, 'distro-settings.json')
  const profileSettings = join(folder, 'profile-settings.json')
  const lastSync = join(folder, 'settings-sync.json')
  await writeFile(distroSettings, '{}')
  syncClaudeProfileSettings(distroSettings, profileSettings, lastSync)

  const refresh = vi.fn(async (input: HostAccountLaunchEnv) => {
    if (input.claude.CLAUDE_CONFIG_DIR === folder) {
      syncClaudeProfileSettings(distroSettings, profileSettings, lastSync)
    }
  })
  const accounts = new RuntimeAccountController()
  accounts.restoreHostLaunchEnv(
    {
      wslDistro: 'Fixture',
      claude: { CLAUDE_CONFIG_DIR: join(folder, 'other-profile') },
      terminal: {}
    },
    () => undefined,
    { refreshClaudeProfile: refresh }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Claude's preparation only reads the account controller.
  const runtime = { accounts } as unknown as OrcaRuntimeWithStructuredSessionAccountHome
  const prepareLaunchAccountHome =
    OrcaRuntimeWithStructuredSessionAccountHome.prototype.prepareStructuredAgentLaunchAccountHome.bind(
      runtime
    )
  const record = {
    ...agentSessionRecordFixture(),
    sessionId,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR' as const, path: folder },
    providerHandleChain: []
  }
  let settingsAtLaunch: unknown
  const environment = async () => ({ CLAUDE_CONFIG_DIR: folder })
  const claude = structuredAgentRuntimeRegistration('claude')
  if (!claude) {
    throw new Error('Claude provider is missing')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture stops the real adapter at command resolution, before any provider or journal I/O.
  const context = {
    deps: {
      stateDirectory: folder,
      prepareLaunchAccountHome,
      resolveWorkspacePath: async () => folder,
      resolveClaudeCommand: async () => {
        settingsAtLaunch = JSON.parse(await readFile(profileSettings, 'utf8'))
        throw new Error('fixture stops before spawning Claude')
      }
    },
    environment: { resolveBaseEnvironment: environment, resolveAgentEnvironment: environment },
    store: {
      selectWritableRecord: () => ({ kind: 'record', record }),
      requireWritableRecord: () => record,
      getRecord: () => record
    },
    followUps: {},
    host: () => null,
    deliverLifecycle: () => undefined
  } as unknown as StructuredAgentAdapterContext
  const adapter = claude.createAdapter(context)
  return {
    refresh,
    changeSettings: (settings: unknown) => writeFile(distroSettings, JSON.stringify(settings)),
    async start() {
      await expect(
        adapter.acquire({
          identity: {
            sessionId,
            workspaceId: record.location.workspaceId,
            hostId: 'local',
            agent: 'claude',
            providerHandle: null
          },
          fence: 1,
          spawnToken: 'fixture-spawn'
        })
      ).rejects.toThrow()
      return settingsAtLaunch
    },
    async close() {
      await adapter.closeAll()
      await rm(folder, { recursive: true })
    }
  }
}
