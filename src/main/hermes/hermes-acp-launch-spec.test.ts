import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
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
    if (originalHermesHome === undefined) {
      delete process.env.HERMES_HOME
    } else {
      process.env.HERMES_HOME = originalHermesHome
    }
    await rm(root, { recursive: true, force: true })
  })

  // The Arguments field, through the producer and services a chat start uses.
  const resolvePath = async (args: string, home = root) => {
    const metadata = structuredAgentRuntimeMetadata('hermes')
    if (!metadata) {
      throw new Error('Hermes has no chat runtime')
    }
    const resolved = await metadata.resolveAccountHome(
      { launchEnv: { HERMES_HOME: home }, location: null, purpose: 'launch', workspacePath: null },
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

  // Hermes runs its root only when its own flags say so: a bare root HERMES_HOME follows the
  // sticky profile again, so the launch must carry `-p default`.
  it('runs the root the Arguments select as default, with the flag Hermes needs', async () => {
    const forward = (args: string, home: string) =>
      HERMES_LAUNCH_SPEC.userLaunchArgs?.(args.split(' '), { HERMES_HOME: home }) ?? []
    expect(await resolvePath('-p default')).toBe(root)
    expect(forward('chat -p default', root)).toEqual(['-p', 'default'])
    // No other flag rides along: a named profile is already pinned by its home, which the flag
    // would re-home Hermes past.
    for (const args of ['chat', '-p work', '--profile=work', '-- -p default', '-p nowhere']) {
      expect(forward(args, root)).toEqual([])
    }
    expect(forward('-p default', join(root, 'profiles', 'work'))).toEqual([])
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
