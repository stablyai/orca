import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DOUBAO_ACCOUNT,
  DOUBAO_LAUNCH_SPEC,
  parseDoubaoAcpModels,
  scrubDoubaoAcpEnvironment
} from './doubao-acp-launch-spec'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'

describe('parseDoubaoAcpModels', () => {
  it('maps `doubao model list --json` output into ACP model catalog choices', () => {
    const stdout = JSON.stringify({
      result: {
        type: 'model_list',
        models: [
          {
            id: 'seed-lite-7b',
            name: 'Doubao 2.1 Lite',
            is_default: true,
            efforts: ['minimal', 'low', 'medium', 'high'],
            default_effort: 'medium'
          },
          {
            id: 'seed-pro-32b',
            name: 'Doubao 2.1 Pro',
            efforts: ['none', 'low', 'high', 'xhigh', 'max', 'unknown'],
            default_effort: 'medium'
          }
        ]
      }
    })

    expect(parseDoubaoAcpModels(stdout)).toEqual([
      {
        id: 'seed-lite-7b',
        label: 'Doubao 2.1 Lite',
        isDefault: true,
        efforts: [
          { value: 'minimal', label: 'minimal' },
          { value: 'low', label: 'low' },
          { value: 'medium', label: 'medium' },
          { value: 'high', label: 'high' }
        ],
        defaultEffort: 'medium',
        declaredDefaultEffort: 'medium'
      },
      {
        id: 'seed-pro-32b',
        label: 'Doubao 2.1 Pro',
        isDefault: false,
        efforts: [
          { value: 'none', label: 'none' },
          { value: 'low', label: 'low' },
          { value: 'high', label: 'high' },
          { value: 'xhigh', label: 'xhigh' },
          { value: 'max', label: 'max' }
        ]
      }
    ])
  })

  it('returns an empty list on invalid JSON or empty model lists', () => {
    expect(parseDoubaoAcpModels('login_required: please run doubao login')).toEqual([])
    expect(parseDoubaoAcpModels('')).toEqual([])
    expect(parseDoubaoAcpModels('not-json')).toEqual([])
    expect(
      parseDoubaoAcpModels(JSON.stringify({ result: { type: 'model_list', models: [] } }))
    ).toEqual([])
  })
})

describe('DOUBAO_LAUNCH_SPEC', () => {
  it.runIf(process.platform === 'win32')(
    'finds the native executable under redirected LocalAppData and npm under AppData case-insensitively',
    () => {
      const homePath = homedir()
      const local = join(homePath, 'local-data')
      const roaming = join(homePath, 'roaming-data')
      const dirs = DOUBAO_LAUNCH_SPEC.installDirectories({
        homePath,
        env: { LocalAppData: local, Appdata: roaming }
      })
      expect(dirs).toContain(join(local, 'doubao_cli', 'app', 'current'))
      expect(dirs).toContain(join(roaming, 'npm'))
    }
  )

  it('launches `doubao acp serve` with expected modes, model discovery, and resume args', () => {
    expect(DOUBAO_LAUNCH_SPEC.command).toBe('doubao')
    expect(DOUBAO_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['acp', 'serve'])
    expect(DOUBAO_LAUNCH_SPEC.env).toEqual({ DOUBAO_CLI_NO_UPDATE_CHECK: '1' })
    expect(DOUBAO_LAUNCH_SPEC.permissionModeConfig).toEqual({
      values: {
        ask: 'ask_always',
        auto: 'ask_risky',
        'full-access': 'always_allow'
      },
      fullAccessAnswersRequests: true,
      reopenReportsEnforcedMode: true
    })

    expect(DOUBAO_LAUNCH_SPEC.sessionHistory.rowAgents).toEqual([])
    expect(DOUBAO_LAUNCH_SPEC.sessionHistory.parseResumeArgs(['--resume', 'sess-42'])).toBeNull()
  })
})

describe('DOUBAO_ACCOUNT', () => {
  it('leaves DOUBAO_HOME unset when pointed at the default home and sets it for isolated homes', async () => {
    const baseEnv = {
      LOCALAPPDATA: join(homedir(), 'local-data'),
      XDG_DATA_HOME: join(homedir(), 'xdg-data'),
      DOUBAO_HOME: ''
    }
    const defaultHome = await DOUBAO_ACCOUNT.resolve({
      launchEnv: baseEnv,
      stateDirectory: join(homedir(), '.orca-test-state')
    })
    const defaultEnv = DOUBAO_ACCOUNT.environment(defaultHome, baseEnv)
    expect(defaultEnv.DOUBAO_HOME).toBeUndefined()

    const customHome = {
      variable: 'DOUBAO_HOME',
      path: join(homedir(), '.orca-test-doubao-account')
    }
    const isolatedEnv = DOUBAO_ACCOUNT.environment(customHome, baseEnv)
    expect(isolatedEnv.DOUBAO_HOME).toBe(customHome.path)
  })

  it('scrubs inherited DOUBAO_HOME when pinned to the default home and keeps custom pins', async () => {
    const baseEnv = {
      LOCALAPPDATA: join(homedir(), 'local-data'),
      XDG_DATA_HOME: join(homedir(), 'xdg-data'),
      DOUBAO_HOME: ''
    }
    const inheritedEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      DOUBAO_HOME: join(homedir(), '.external-doubao-home'),
      ...(process.platform === 'win32'
        ? { doubao_home: join(homedir(), '.external-doubao-lower') }
        : {})
    }
    const defaultHome = await DOUBAO_ACCOUNT.resolve({
      launchEnv: baseEnv,
      stateDirectory: join(homedir(), '.orca-test-state')
    })
    const defaultEnv = DOUBAO_ACCOUNT.environment(defaultHome, baseEnv)
    const defaultDeleted = scrubDoubaoAcpEnvironment(defaultEnv, inheritedEnv)
    expect(defaultDeleted).toContain('DOUBAO_HOME')
    const defaultChildEnv = resolveProviderChildEnv(
      { env: defaultEnv, envToDelete: defaultDeleted },
      inheritedEnv
    )
    expect(defaultChildEnv.DOUBAO_HOME).toBeUndefined()
    expect(defaultChildEnv.doubao_home).toBeUndefined()

    const customHome = {
      variable: 'DOUBAO_HOME',
      path: join(homedir(), '.orca-test-doubao-account')
    }
    const isolatedEnv = DOUBAO_ACCOUNT.environment(customHome, baseEnv)
    const isolatedDeleted = DOUBAO_LAUNCH_SPEC.scrubEnvironment?.(isolatedEnv, inheritedEnv) ?? []
    expect(isolatedDeleted).toEqual([])
    const isolatedChildEnv = resolveProviderChildEnv(
      { env: isolatedEnv, envToDelete: isolatedDeleted },
      inheritedEnv
    )
    expect(isolatedChildEnv.DOUBAO_HOME).toBe(customHome.path)
  })
})
