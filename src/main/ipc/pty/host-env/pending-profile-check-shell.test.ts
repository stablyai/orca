import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import {
  pendingAgentHookBirthProof,
  startAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { hookServerSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { createCodexRuntimeHomeLaunchPreparation } from '../../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { resolvePtySpawnHostEnv } from './spawn-host-env'

const root = mkdtempSync(join(tmpdir(), 'orca-pending-check-'))

afterEach(() => {
  agentHookServer.stop()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('gives a plain shell the hook locations while the new-profile check is still running', async () => {
  const [home, userData] = [join(root, 'home'), join(root, 'userData')]
  for (const dir of [home, userData]) {
    mkdirSync(dir)
  }
  for (const [key, dir] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    SHELL: '/bin/sh',
    XDG_CONFIG_HOME: join(root, 'xdg'),
    CODEX_HOME: join(root, 'codex'),
    CLAUDE_CONFIG_DIR: join(root, 'claude')
  })) {
    vi.stubEnv(key, dir)
  }
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    getCliLauncherPath: () => join(root, 'orca'),
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const settings = getDefaultSettings(home)
  const footprint = Promise.withResolvers<'unknown'>()
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettingsAndFlush: async () => {} },
    { rootTrace: 'absent', readFootprint: () => footprint.promise }
  )
  await agentHookServer.start({
    ...hookServerSettings(settings, () => null),
    userDataPath: userData
  })
  const { env } = await resolvePtySpawnHostEnv({
    launchAgent: undefined,
    command: undefined,
    resumeProviderSession: undefined,
    env: { HOME: home },
    cwd: root,
    shellOverride: undefined,
    expectedWslDistro: null,
    codexSelectionTarget: { runtime: 'host' },
    preAdopted: false,
    isDaemonHostSpawn: true,
    callerNamedSession: false,
    mintedSessionId: true,
    resumeOnSelectedAccount: false,
    emptySessionIdSkipsHostEnv: false,
    requestedAgentTeamsPath: undefined,
    provider: new LocalPtyProvider(),
    sessionId: 'pending-shell',
    deps: {
      ...makeRuntimePtySpawnTestDeps(),
      getSettings: () => settings,
      getSelectedCodexHomePath: createCodexRuntimeHomeLaunchPreparation({
        getSettings: () => settings,
        getRuntimeHome: () => ({ prepareForCodexLaunchAsync: async () => null })
      })
    }
  })
  expect(pendingAgentHookBirthProof()).toBe(proof)
  expect(env?.ORCA_AGENT_HOOK_ENDPOINT).toBe(agentHookServer.endpointFilePath)
  expect(env).toMatchObject({
    ORCA_AGENT_HOOK_TOKEN: expect.stringMatching(/./),
    ORCA_AGENT_HOOK_PORT: expect.stringMatching(/./),
    ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: expect.stringMatching(/./)
  })
  footprint.resolve('unknown')
  await proof
})
