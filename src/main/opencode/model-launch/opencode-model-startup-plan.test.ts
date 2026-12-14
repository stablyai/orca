import { delimiter } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getOpenCodeCliCapabilities } from '../../../shared/agent-launch/startup/opencode-cli-version'
import { resolveAgentStartupPlanInputs } from '../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  OPENCODE_MODEL_NOT_FOUND_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL,
  OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
} from '../../../shared/agent-launch/choices/agent-launch-model-preferences'

const LOGIN_SHELL_BIN = '/login-shell/bin'

const {
  hydrateShellPath,
  mergePersistedWindowsPathAsync,
  probeOpenCodeCliVersion,
  probeOpenCodeLaunchModelContext,
  resolveOpenCodeDirectModelExecutable
} = vi.hoisted(() => ({
  hydrateShellPath: vi.fn(),
  mergePersistedWindowsPathAsync: vi.fn(),
  probeOpenCodeCliVersion: vi.fn(),
  probeOpenCodeLaunchModelContext: vi.fn(),
  resolveOpenCodeDirectModelExecutable: vi.fn()
}))
const addLoginShellPath = async () => ({ ok: true, segments: [LOGIN_SHELL_BIN] })
const loginShellMissingOpenCode = async () => ({ ok: true, segments: [] })

vi.mock('../../startup/shell-environment/hydrate-shell-path', () => ({
  hydrateShellPath,
  mergePathSegments: (segments: string[]) => {
    process.env.PATH = [...segments, process.env.PATH].join(delimiter)
  }
}))
vi.mock('../../pty/environment/windows-environment-path', () => ({
  mergePersistedWindowsPathAsync
}))
vi.mock('../../ipc/command-path/command-path-resolver', () => ({
  resolveCommandOnLocalPath: async (command: string, options: { env?: NodeJS.ProcessEnv }) =>
    options.env?.PATH?.split(delimiter).includes(LOGIN_SHELL_BIN)
      ? `${LOGIN_SHELL_BIN}/${command}`
      : null
}))
vi.mock('./opencode-cli-version', () => ({ probeOpenCodeCliVersion }))
vi.mock('./opencode-model-executable', () => ({ resolveOpenCodeDirectModelExecutable }))
vi.mock('./opencode-launch-model-context', () => ({ probeOpenCodeLaunchModelContext }))
vi.mock('../../managed-data-accounts/launch-environment', () => ({
  applyManagedDataAccountEnvironment: () => {}
}))

import {
  buildExecutionHostAgentStartupPlan,
  prepareOpenCodeModelStartupInputs,
  resolveOpenCodeModelLaunchRoute
} from './opencode-model-startup-plan'

const FLASH = 'opencode-go/deepseek-v4.1-flash'

const createOptions = (
  settings = {},
  platform: NodeJS.Platform = process.platform,
  sessionOptions: Record<string, string | boolean> = { model: FLASH }
) => ({
  inputs: resolveAgentStartupPlanInputs({
    agent: 'opencode',
    settings,
    platform,
    isRemote: false,
    shell: undefined,
    sessionOptions
  }),
  cwd: process.cwd()
})
const options = createOptions()

const withPlatform = async <T>(platform: NodeJS.Platform, run: () => Promise<T>): Promise<T> => {
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    return await run()
  } finally {
    Object.defineProperty(process, 'platform', { value: original, configurable: true })
  }
}

describe('resolveOpenCodeModelLaunchRoute', () => {
  const originalPath = process.env.PATH

  beforeEach(() => {
    process.env.PATH = '/usr/bin'
    probeOpenCodeCliVersion.mockResolvedValue(getOpenCodeCliCapabilities('opencode v2.4.3'))
  })

  afterEach(() => {
    process.env.PATH = originalPath
    vi.clearAllMocks()
  })

  it('launches OpenCode found on the current PATH without waiting for the login-shell probe', async () => {
    process.env.PATH = `${LOGIN_SHELL_BIN}${delimiter}/usr/bin`
    hydrateShellPath.mockReturnValue(new Promise(() => {}))

    await expect(resolveOpenCodeModelLaunchRoute(options)).resolves.toMatchObject({
      command: 'opencode',
      legacy: false
    })
    expect(hydrateShellPath).not.toHaveBeenCalled()
  })

  it('finds OpenCode on the login-shell PATH that the terminal launch uses', async () => {
    hydrateShellPath.mockImplementation(addLoginShellPath)

    await withPlatform('darwin', async () => {
      await expect(
        resolveOpenCodeModelLaunchRoute(createOptions({}, 'darwin'))
      ).resolves.toMatchObject({
        command: 'opencode',
        legacy: false
      })
    })
    expect(hydrateShellPath.mock.calls).toEqual([[{ force: 'if-idle' }]])
    expect(probeOpenCodeCliVersion).toHaveBeenCalledWith(
      expect.objectContaining({ executablePath: `${LOGIN_SHELL_BIN}/opencode` })
    )
  })

  it('does not probe the login shell for a missing explicit OpenCode path', async () => {
    await expect(
      resolveOpenCodeModelLaunchRoute(
        createOptions({ agentCmdOverrides: { opencode: '/missing/opencode' } })
      )
    ).rejects.toMatchObject({ message: OPENCODE_MODEL_NOT_FOUND_REFUSAL })
    expect(hydrateShellPath).not.toHaveBeenCalled()
  })

  it('reports a missing OpenCode instead of asking for an update', async () => {
    hydrateShellPath.mockImplementation(loginShellMissingOpenCode)

    await withPlatform('darwin', async () => {
      await expect(
        resolveOpenCodeModelLaunchRoute(createOptions({}, 'darwin'))
      ).rejects.toMatchObject({
        code: 'capability_unsupported',
        message: OPENCODE_MODEL_NOT_FOUND_REFUSAL
      })
    })
    expect(hydrateShellPath.mock.calls).toEqual([[{ force: 'if-idle' }]])
    expect(probeOpenCodeCliVersion).not.toHaveBeenCalled()
  })

  it('reads the registry PATH on Windows instead of probing the PowerShell profile', async () => {
    mergePersistedWindowsPathAsync.mockImplementation(async (env: NodeJS.ProcessEnv) => {
      env.PATH = `${env.PATH}${delimiter}${LOGIN_SHELL_BIN}`
    })
    await withPlatform('win32', async () => {
      await expect(
        resolveOpenCodeModelLaunchRoute(createOptions({}, 'win32'))
      ).resolves.toMatchObject({ legacy: false })
    })
    expect(hydrateShellPath).not.toHaveBeenCalled()
    expect(mergePersistedWindowsPathAsync.mock.calls).toEqual([
      [process.env, { forceRefresh: false }]
    ])
    expect(probeOpenCodeCliVersion).toHaveBeenCalledWith(
      expect.objectContaining({ executablePath: `${LOGIN_SHELL_BIN}/opencode` })
    )
  })

  it('asks for version output when the installed CLI reports no recognizable version', async () => {
    process.env.PATH = LOGIN_SHELL_BIN
    probeOpenCodeCliVersion.mockResolvedValue(getOpenCodeCliCapabilities('development build'))

    await expect(resolveOpenCodeModelLaunchRoute(options)).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
    })
  })

  it('still refuses an unsupported OpenCode version', async () => {
    hydrateShellPath.mockImplementation(addLoginShellPath)
    probeOpenCodeCliVersion.mockResolvedValue(getOpenCodeCliCapabilities('opencode v2.0.1'))

    await withPlatform('darwin', async () => {
      await expect(
        resolveOpenCodeModelLaunchRoute(createOptions({}, 'darwin'))
      ).rejects.toMatchObject({
        message: OPENCODE_MODEL_VERSION_REFUSAL
      })
    })
  })
})

describe('prepareOpenCodeModelStartupInputs', () => {
  const originalPath = process.env.PATH

  beforeEach(() => {
    process.env.PATH = `${LOGIN_SHELL_BIN}${delimiter}/usr/bin`
    probeOpenCodeCliVersion.mockResolvedValue(getOpenCodeCliCapabilities('opencode v2.4.3'))
    resolveOpenCodeDirectModelExecutable.mockResolvedValue(`${LOGIN_SHELL_BIN}/opencode`)
    probeOpenCodeLaunchModelContext.mockResolvedValue({ primaryAgent: 'build' })
  })

  afterEach(() => {
    process.env.PATH = originalPath
    vi.clearAllMocks()
  })

  it('composes --model and --effort into the v2 config overlay and preserves model-only launches', async () => {
    const withEffort = await buildExecutionHostAgentStartupPlan({
      ...createOptions({}, process.platform, { model: FLASH, effort: 'max' }),
      prompt: ''
    })
    expect(withEffort).not.toBeNull()
    expect(JSON.parse(withEffort!.env?.OPENCODE_CONFIG_CONTENT ?? '{}')).toEqual({
      model: `${FLASH}#max`,
      agents: { build: { model: `${FLASH}#max` } }
    })
    expect(withEffort!.sessionOptions).toEqual({ model: FLASH, effort: 'max' })

    const modelOnly = await prepareOpenCodeModelStartupInputs(
      createOptions({}, process.platform, { model: FLASH })
    )
    expect(JSON.parse(modelOnly.inputs.agentEnv?.OPENCODE_CONFIG_CONTENT ?? '{}')).toEqual({
      model: FLASH,
      agents: { build: { model: FLASH } }
    })

    const defaultEffort = await prepareOpenCodeModelStartupInputs(
      createOptions({}, process.platform, { model: `${FLASH}#high`, effort: 'default' })
    )
    expect(JSON.parse(defaultEffort.inputs.agentEnv?.OPENCODE_CONFIG_CONTENT ?? '{}')).toEqual({
      model: FLASH,
      agents: { build: { model: FLASH } }
    })
  })

  it('composes --model and --effort into the CLI flag on verified legacy OpenCode 1.x', async () => {
    probeOpenCodeCliVersion.mockResolvedValue(getOpenCodeCliCapabilities('opencode 1.18.30'))
    const plan = await buildExecutionHostAgentStartupPlan({
      ...createOptions({}, process.platform, { model: FLASH, effort: 'max' }),
      prompt: ''
    })
    expect(plan).not.toBeNull()
    expect(plan!.launchCommand).toContain('--model')
    expect(plan!.launchCommand).toContain(`${FLASH}#max`)
  })

  it('still refuses unsupported effort values or extra terminal session options', async () => {
    await expect(
      prepareOpenCodeModelStartupInputs(
        createOptions({}, process.platform, { model: FLASH, effort: 'turbo' })
      )
    ).rejects.toMatchObject({ code: 'capability_unsupported' })

    await expect(
      prepareOpenCodeModelStartupInputs(
        createOptions({}, process.platform, { model: FLASH, effort: 'max', fastMode: true })
      )
    ).rejects.toMatchObject({ code: 'capability_unsupported' })
  })
})
