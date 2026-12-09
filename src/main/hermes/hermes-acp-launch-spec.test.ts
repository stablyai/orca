import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import type { StructuredAgentLaunchBasis } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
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
  const resolvePath = async (
    args: string,
    home = root,
    launchEnv: NodeJS.ProcessEnv = { HERMES_HOME: home }
  ) => {
    const metadata = structuredAgentRuntimeMetadata('hermes')
    if (!metadata) {
      throw new Error('Hermes has no chat runtime')
    }
    const resolved = await metadata.resolveAccountHome(
      { launchEnv, location: null, purpose: 'launch', workspacePath: null },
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
  })

  // The launch's argv, through the resolver a chat start uses.
  const launchArgs = async (
    home: string,
    overrides: Partial<StructuredAgentLaunchBasis> = {}
  ): Promise<string[]> => {
    const part = acpStructuredLaunchPart(HERMES_LAUNCH_SPEC, {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => '/usr/local/bin/hermes',
      resolveLaunchArgs: () => [],
      probeVersion: async () => ({ status: 'supported', version: '0.23.1' }),
      dataDirectory: root
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpStructuredLaunchPart reads only accountHome and providerHandleChain on record.
    const record = {
      accountHome: { variable: 'HERMES_HOME', path: home },
      providerHandleChain: []
    } as never
    const basis: StructuredAgentLaunchBasis = {
      record,
      launchDirectory: async () => root,
      baseEnvironment: async () => ({ HOME: root, USERPROFILE: root, PATH: '' }),
      launchEnv: () => ({}),
      environment: async () => ({ HOME: root, USERPROFILE: root, PATH: '' }),
      visuals: async () => null,
      instructions: async () => null,
      toolServers: async () => SessionMcpTools.none,
      linkedSkills: async () => NO_LINKED_SKILLS,
      ownSkills: async () => [],
      linkedSkillsRefused: () => {},
      commandSettings: () => ({}),
      readOnly: null,
      toolFree: false,
      permissionMode: 'ask',
      ...overrides
    }
    const { launch } = await part(basis, {
      sessionId: 's1',
      workspaceId: 'w1',
      hostId: 'local',
      agent: 'hermes' as const,
      providerHandle: null
    })
    return launch.args
  }

  // Hermes runs its root only when its own flags say so: a root HERMES_HOME follows the sticky
  // profile again, so a chat pinned there carries `-p default`, whatever the Arguments say now.
  it('names the root its pin is, in every launch', async () => {
    expect(await resolvePath('-p default')).toBe(root)
    expect(await launchArgs(root)).toEqual(['acp', '-p', 'default'])
    // A read-only or tool-free launch takes no user overrides, yet still runs the home it pinned.
    expect(await launchArgs(root, { readOnly: 'look-around' })).toEqual(['acp', '-p', 'default'])
    expect(await launchArgs(root, { toolFree: true })).toEqual(['acp', '-p', 'default'])
    // A named pin already names its store, and a flag there would re-home Hermes past it.
    expect(await launchArgs(join(root, 'profiles', 'work'))).toEqual(['acp'])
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
    for (const args of ['-p nowhere', '-p "Odd Name"']) {
      warn.mockClear()
      for (let i = 0; i < 3; i++) {
        await resolvePath(args)
      }
      expect(warn).toHaveBeenCalledTimes(1)
    }
  })
})
