import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { resolveAcpLaunchCommand } from '../acp/launch/acp-launch-command'
import { isAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import { acpProcessEnvironment } from '../acp/launch/acp-launch-invocation'
import { HERMES_LAUNCH_SPEC } from './hermes-acp-launch-spec'

const unused = (): never => {
  throw new Error('unused')
}

describe('Hermes chat account home', () => {
  const originalHermesHome = process.env.HERMES_HOME
  let root: string

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    root = await mkdtemp(join(tmpdir(), 'orca-hermes-home-'))
    process.env.HERMES_HOME = root
    for (const profile of ['work', 'sticky', 'ghost', 'deleted', '.deleted']) {
      await mkdir(join(root, 'profiles', profile), { recursive: true })
    }
    await writeFile(join(root, 'profiles', 'work', 'config.yaml'), '')
    await writeFile(join(root, 'profiles', 'deleted', 'config.yaml'), '')
    await writeFile(join(root, 'profiles', '.deleted', 'deleted'), 'deleted\n')
    await writeFile(join(root, 'active_profile'), 'sticky\n')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    if (originalHermesHome === undefined) {
      delete process.env.HERMES_HOME
    } else {
      process.env.HERMES_HOME = originalHermesHome
    }
    await rm(root, { recursive: true, force: true })
  })

  // The Arguments field, through the producer and services a chat start uses.
  const resolveHome = async (
    args: string,
    home = root,
    launchEnv: NodeJS.ProcessEnv = { HERMES_HOME: home },
    hermesProfile?: string
  ) => {
    const metadata = structuredAgentRuntimeMetadata('hermes')
    if (!metadata) {
      throw new Error('Hermes has no chat runtime')
    }
    return metadata.resolveAccountHome(
      { launchEnv, location: null, purpose: 'launch', workspacePath: null, hermesProfile },
      {
        getClaudeConfigDirectory: unused,
        prepareCodexLaunchHome: unused,
        readCodexLaunchHome: unused,
        workspaceTrustSettings: unused,
        workspaceTrustRepoDecision: unused,
        hostLaunchEnvironment: unused,
        stateDirectory: root,
        launchArgs: (agent) =>
          structuredAgentConfiguredArgs(agent, { agentDefaultArgs: { hermes: args } }),
        hostSettings: () => ({})
      }
    )
  }
  const resolvePath = async (...args: Parameters<typeof resolveHome>) => {
    const resolved = await resolveHome(...args)
    return 'path' in resolved ? resolved.path : null
  }

  it('pins the profile the Arguments select, as Hermes resolves -p', async () => {
    const work = join(root, 'profiles', 'work')
    for (const args of ['--yolo -p work', '--profile Work', '--profile=work', 'chat -p " work "']) {
      expect(await resolvePath(args)).toBe(work)
    }
    // A home that already names a profile resolves -p against its root.
    expect(await resolvePath('-p work', join(root, 'profiles', 'sticky'))).toBe(work)
    // Hermes stops scanning at `--`, and leaves another tool's option value alone.
    expect(await resolvePath('-- -p work')).toBe(join(root, 'profiles', 'sticky'))
    expect(await resolvePath('-p no:xdist')).toBe(join(root, 'profiles', 'sticky'))
  })

  it('runs where bare Hermes does when the Arguments select no profile it would run', async () => {
    const sticky = join(root, 'profiles', 'sticky')
    // Hermes' -p needs a live profile: one with identity files that was not deleted.
    for (const args of ['-p missing', '-p ghost', '-p deleted', '-p "Work Bot"', '-p work "']) {
      expect(await resolvePath(args)).toBe(sticky)
    }
    expect(await resolvePath('-p default')).toBe(sticky)
    await rm(join(root, 'active_profile'))
    expect(await resolvePath('-p default', join(root, 'profiles', 'work'))).toBe(root)
  })

  it('pins an explicit bot profile instead of the host selection, refusing deleted profiles', async () => {
    const env = { HERMES_HOME: root }
    expect(await resolvePath('-p default', root, env, 'work')).toBe(join(root, 'profiles', 'work'))
    const accountHome = await resolveHome('-p work', root, env, 'default')
    expect(accountHome).toEqual({ variable: 'HERMES_HOME', path: root, hermesProfile: 'default' })
    expect(isAgentSessionAccountHome(accountHome)).toBe(true)
    expect(isAgentSessionAccountHome({ ...accountHome, hermesProfile: 42 })).toBe(false)
    expect(isAgentSessionAccountHome({ ...accountHome, hermesProfile: '../work' })).toBe(false)
    expect(
      resolveAcpLaunchCommand(HERMES_LAUNCH_SPEC, env, {
        accountHome,
        dataDirectory: null,
        resolveCommand: () => join(root, 'hermes')
      }).prefixArgs
    ).toEqual(['-p', 'default'])
    await expect(resolvePath('-p work', root, env, 'deleted')).rejects.toThrow(
      "Hermes profile 'deleted' does not exist on this computer."
    )
  })

  it('finds the Windows install from the host LOCALAPPDATA the settings overlay omits', async () => {
    const originalPlatform = process.platform
    const hostLocal = join(root, 'host', 'Local')
    const overrideLocal = join(root, 'override', 'Local')
    await mkdir(join(hostLocal, 'hermes'), { recursive: true })
    await mkdir(join(overrideLocal, 'hermes'), { recursive: true })
    vi.stubEnv('HERMES_HOME', undefined)
    vi.stubEnv('LOCALAPPDATA', hostLocal)
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      expect(await resolvePath('', root, {})).toBe(join(hostLocal, 'hermes'))
      expect(await resolvePath('', root, { LOCALAPPDATA: overrideLocal })).toBe(
        join(overrideLocal, 'hermes')
      )
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  it('warns once per problem across repeated chat starts', async () => {
    const warn = vi.mocked(console.warn)
    for (const args of ['-p nowhere', '-p "Odd Name"', '-p default']) {
      warn.mockClear()
      for (let i = 0; i < 3; i++) {
        await resolvePath(args)
      }
      expect(warn).toHaveBeenCalledTimes(1)
    }
  })

  it('strips per-chat scratch variables from the spawned Hermes process environment', () => {
    const processEnv = acpProcessEnvironment({
      spec: HERMES_LAUNCH_SPEC,
      env: {
        HERMES_HOME: root,
        ORCA_CHAT_SCRATCH_DIR: '/orca-data/chat-scratch/abc',
        ORCA_CHAT_VISUALS_DIR: '/orca-data/native-chat-visuals/abc'
      },
      envToDelete: []
    })
    expect(processEnv.env.ORCA_CHAT_SCRATCH_DIR).toBeUndefined()
    expect(processEnv.env.ORCA_CHAT_VISUALS_DIR).toBeUndefined()
    expect(processEnv.envToDelete).toContain('ORCA_CHAT_SCRATCH_DIR')
    expect(processEnv.envToDelete).toContain('ORCA_CHAT_VISUALS_DIR')
  })
})
