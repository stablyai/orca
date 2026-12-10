import { delimiter } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getOpenCodeCliCapabilities } from '../../../shared/agent-launch/startup/opencode-cli-version'
import { resolveAgentStartupPlanInputs } from '../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  OPENCODE_MODEL_CONFIG_REFUSAL,
  OPENCODE_MODEL_NOT_FOUND_REFUSAL,
  OPENCODE_MODEL_TRANSPORT_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL,
  OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
} from '../../../shared/agent-launch/choices/agent-launch-model-preferences'

const LOGIN_SHELL_BIN = '/login-shell/bin'

const {
  hydrateShellPath,
  mergePersistedWindowsPathAsync,
  probeOpenCodeCliVersion,
  probeOpenCodeLaunchModelContext
} = vi.hoisted(() => ({
  hydrateShellPath: vi.fn(),
  mergePersistedWindowsPathAsync: vi.fn(),
  probeOpenCodeCliVersion: vi.fn(),
  probeOpenCodeLaunchModelContext: vi.fn()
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
vi.mock('./opencode-launch-model-context', () => ({ probeOpenCodeLaunchModelContext }))
vi.mock('../../managed-data-accounts/launch-environment', () => ({
  applyManagedDataAccountEnvironment: () => {}
}))

import {
  prepareOpenCodeModelStartupInputs,
  resolveOpenCodeModelLaunchRoute
} from './opencode-model-startup-plan'

const createOptions = (settings = {}, platform: NodeJS.Platform = process.platform) => ({
  inputs: resolveAgentStartupPlanInputs({
    agent: 'opencode',
    settings,
    platform,
    isRemote: false,
    shell: undefined,
    sessionOptions: { model: 'opencode-go/deepseek-v4.1-flash' }
  }),
  cwd: process.cwd()
})
const options = createOptions()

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

    await expect(resolveOpenCodeModelLaunchRoute(options)).resolves.toMatchObject({
      command: 'opencode',
      legacy: false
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

    await expect(resolveOpenCodeModelLaunchRoute(options)).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: OPENCODE_MODEL_NOT_FOUND_REFUSAL
    })
    expect(hydrateShellPath.mock.calls).toEqual([[{ force: 'if-idle' }]])
    expect(probeOpenCodeCliVersion).not.toHaveBeenCalled()
  })

  it('reads the registry PATH on Windows instead of probing the PowerShell profile', async () => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    mergePersistedWindowsPathAsync.mockImplementation(async (env: NodeJS.ProcessEnv) => {
      env.PATH = `${env.PATH}${delimiter}${LOGIN_SHELL_BIN}`
    })
    try {
      await expect(
        resolveOpenCodeModelLaunchRoute(createOptions({}, 'win32'))
      ).resolves.toMatchObject({ legacy: false })
    } finally {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    }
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

    await expect(resolveOpenCodeModelLaunchRoute(options)).rejects.toMatchObject({
      message: OPENCODE_MODEL_VERSION_REFUSAL
    })
  })

  it('refuses non-default effort on legacy OpenCode 1.x while allowing default effort', async () => {
    process.env.PATH = LOGIN_SHELL_BIN
    probeOpenCodeCliVersion.mockResolvedValue(getOpenCodeCliCapabilities('opencode v1.18.32'))

    const withEffort = (effort: string) => ({
      inputs: resolveAgentStartupPlanInputs({
        agent: 'opencode',
        settings: {},
        platform: process.platform,
        isRemote: false,
        shell: undefined,
        sessionOptions: { model: 'opencode-go/deepseek-v4.1-flash', effort }
      }),
      cwd: process.cwd()
    })

    await expect(prepareOpenCodeModelStartupInputs(withEffort('high'))).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: OPENCODE_MODEL_VERSION_REFUSAL
    })
    await expect(prepareOpenCodeModelStartupInputs(withEffort('default'))).resolves.toMatchObject({
      inputs: { sessionOptions: { model: 'opencode-go/deepseek-v4.1-flash', effort: 'default' } }
    })
  })

  it('writes the effort variant into OPENCODE_CONFIG_CONTENT on OpenCode 2.x', async () => {
    process.env.PATH = LOGIN_SHELL_BIN
    probeOpenCodeCliVersion.mockResolvedValue(getOpenCodeCliCapabilities('opencode v2.5.1'))
    probeOpenCodeLaunchModelContext.mockResolvedValue({ primaryAgent: 'build' })

    const prepared = await prepareOpenCodeModelStartupInputs({
      inputs: resolveAgentStartupPlanInputs({
        agent: 'opencode',
        settings: {},
        platform: process.platform,
        isRemote: false,
        shell: undefined,
        sessionOptions: { model: 'openai/gpt-6.3-astra', effort: 'xhigh' }
      }),
      cwd: process.cwd()
    })
    expect(prepared.inputs.agentArgs).toBe('--standalone')
    expect(JSON.parse(prepared.inputs.agentEnv?.OPENCODE_CONFIG_CONTENT ?? 'null')).toEqual({
      model: 'openai/gpt-6.3-astra#xhigh',
      agents: { build: { model: 'openai/gpt-6.3-astra#xhigh' } }
    })
  })

  it('refuses configured OpenCode args and invalid config content on 2.x while allowing args on legacy 1.x', async () => {
    process.env.PATH = `${LOGIN_SHELL_BIN}${delimiter}/usr/bin`

    await expect(
      resolveOpenCodeModelLaunchRoute(
        createOptions({ agentDefaultArgs: { opencode: '--log-level debug' } })
      )
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: OPENCODE_MODEL_TRANSPORT_REFUSAL
    })

    await expect(
      resolveOpenCodeModelLaunchRoute(
        createOptions({ agentDefaultEnv: { opencode: { OPENCODE_CONFIG_CONTENT: '{invalid' } } })
      )
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: OPENCODE_MODEL_CONFIG_REFUSAL
    })

    probeOpenCodeCliVersion.mockResolvedValue(getOpenCodeCliCapabilities('opencode v1.18.30'))
    await expect(
      resolveOpenCodeModelLaunchRoute(
        createOptions({ agentDefaultArgs: { opencode: '--log-level debug' } })
      )
    ).resolves.toMatchObject({ legacy: true })
  })
})
