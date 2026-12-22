import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import * as agyGate from '../../../../shared/shell/launch/agents/agy-shell-function'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { antigravityHookService } from '../../../antigravity/hook-service'
import { claudeHookService } from '../../../claude/hook-service'
import { commandCodeHookService } from '../../../command-code/hook-service'
import { copilotHookService } from '../../../copilot/hook-service'
import { runCodexHookPassRequest } from '../../../codex/hooks/installation/codex-hook-pass-worker'
import { readCodexHookHomeStatus } from '../../../codex/hooks/reconciliation/codex-hook-status'
import { codexHookService } from '../../../codex/hooks/installation/hook-service'
import { getOrcaManagedCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import { cursorHookService } from '../../../cursor/hook-service'
import { dshHookService } from '../../../dsh/hook-service'
import { hermesHookService } from '../../../hermes/hook-service'
import { jcodeHookService } from '../../../jcode/hook-service'
import { kiroHookService } from '../../../kiro/hook-service'
import { kimiHookService } from '../../../kimi/hook-service'
import { qoderCnHookService } from '../../../qoder/hook-service'
import { devinHookService } from '../../../devin/hook-service'
import { droidHookService } from '../../../droid/hook-service'
import { geminiHookService } from '../../../gemini/hook-service'
import { grokHookService } from '../../../grok/hook-service'
import { museHookService } from '../../../muse/hook-service'
import { zcodeHookService } from '../../../zcode/hook-service'
import { readDevinHooksSource } from '../../../devin/hook-config-json'
import { readMuseSettingsSource } from '../../../muse/hook-config-json'
import { readZCodeConfigSource } from '../../../zcode/hook-config-json'
import { mergeManagedAgentHookReport } from '../managed-agent-hook-status-report'
import { parseHooksJsonText, readHooksJsonWithRaw } from './hooks-json-read'

vi.mock('../../../codex/trust/project-trust/codex-project-trust-worker-client', () => ({
  runCodexHookPassOnTrustWorker: async (request: Parameters<typeof runCodexHookPassRequest>[0]) =>
    runCodexHookPassRequest(request)
}))

type Installer = {
  getStatus: () => AgentHookInstallStatus
  install: () => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
  remove: () => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
}

const INSTALLERS: [string, Installer][] = [
  ['Antigravity', antigravityHookService],
  ['Claude', claudeHookService],
  ['Command Code', commandCodeHookService],
  ['Copilot', copilotHookService],
  ['Devin', devinHookService],
  ['Droid', droidHookService],
  ['Gemini', geminiHookService],
  // Grok skips an existing hook-less config on automatic installs, so this is the user's Install click.
  [
    'Grok',
    {
      getStatus: () => grokHookService.getStatus(),
      install: () => grokHookService.install({ userInitiated: true }),
      remove: () => grokHookService.remove()
    }
  ],
  ['Muse', museHookService],
  ['ZCode', zcodeHookService]
]
const NUL_FILLED = Buffer.alloc(1_866)
const USER_SETTINGS = '{\n  "userSetting": "kept"\n}\n'

let home = ''
setAppEnvironment({
  getPath: () => join(home, 'userData'),
  getAppPath: () => join(home, 'app'),
  getVersion: () => '0.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})
beforeEach(() => {
  vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
  home = mkdtempSync(join(tmpdir(), 'orca-blank-hook-installers-'))
  homedirMock.mockReturnValue(home)
  vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  vi.stubEnv('FACTORY_HOME_OVERRIDE', '')
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

type ReaderCases = { parse?: string; read?: string }
const localServices: [string, Installer | typeof dshHookService, ReaderCases?][] = [
  ['DSH', dshHookService, {}],
  ['Hermes', hermesHookService, { parse: 'plugins: [', read: '---\na: 1\n---\nb: 2\n' }],
  [
    'Jcode',
    jcodeHookService,
    { parse: '[hooks]\npre_tool = "open', read: '[hooks]\npre_tool = { cmd = "ok" }' }
  ],
  ['Antigravity', antigravityHookService],
  ['Claude', claudeHookService],
  [
    'Codex',
    {
      getStatus: () => codexHookService.getStatus(getOrcaManagedCodexHomePath()),
      install: () => codexHookService.install(),
      remove: () => codexHookService.remove()
    }
  ],
  ['Command Code', commandCodeHookService],
  ['Copilot', copilotHookService],
  ['Cursor', cursorHookService],
  ['Devin', devinHookService],
  ['Droid', droidHookService],
  ['Gemini', geminiHookService],
  ['Grok', grokHookService],
  ['Kimi', kimiHookService, { parse: 'values = [' }],
  ['Kiro', kiroHookService],
  ['ZCode', zcodeHookService],
  ['Muse', museHookService],
  ['Qoder China', qoderCnHookService]
]

it.each(localServices)(
  '%s distinguishes syntax and read failures and preserves the file',
  async (name, service, cases = { parse: '{"hooks":', read: '[]' }) => {
    vi.stubEnv('CODEX_HOME', join(home, '.codex'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(home, 'userData'))
    for (const key of [
      'COPILOT_HOME',
      'DSH_HOME',
      'HERMES_HOME',
      'JCODE_HOME',
      'GROK_HOME',
      'KIMI_CODE_HOME',
      'KIRO_HOME',
      'ZCODE_CLI_SETTINGS_FILE',
      'QODERCN_CONFIG_DIR',
      'QODERCN_CLI_HOME'
    ]) {
      vi.stubEnv(key, '')
    }
    const path = (await service.getStatus()).configPath
    const configPath = name === 'Kiro' ? join(path, 'demo.json') : path
    expect(configPath.startsWith(home + sep)).toBe(true)
    mkdirSync(dirname(configPath), { recursive: true })
    if (name === 'Codex') {
      const runtimeHome = getOrcaManagedCodexHomePath()
      expect(readCodexHookHomeStatus(runtimeHome, null).failureKind).toBeUndefined()
      const refused = readCodexHookHomeStatus(runtimeHome, {
        kind: 'refused',
        codexVersion: '0.1',
        failure: 'unsupported'
      })
      expect(refused).toMatchObject({ state: 'not_installed', failureKind: 'version' })
      const [off] = mergeManagedAgentHookReport([refused], { agentStatusHooksEnabled: false })
      expect(off.state).toBe('skipped')
      expect(off.failureKind).toBeUndefined()
    }
    for (const [failureKind, text] of Object.entries(cases)) {
      writeFileSync(configPath, text)
      const actions: (keyof Installer)[] = ['getStatus', 'install', 'remove']
      for (const action of actions) {
        const status = await service[action]()
        expect(status).toMatchObject({
          state: 'error',
          failureKind,
          configPath: failureKind === 'parse' ? configPath : path
        })
        expect(readFileSync(configPath, 'utf8')).toBe(text)
      }
    }
    if (name === 'Antigravity') {
      let edit = 0
      writeFileSync(configPath, '{}')
      const result = await antigravityHookService.install({
        shouldContinue: () => {
          writeFileSync(configPath, JSON.stringify({ edit: ++edit }))
          return true
        }
      })
      expect(result).toMatchObject({ state: 'error', failureKind: 'race' })
    }
    if (name !== 'Hermes') {
      if (name !== 'DSH') {
        renameSync(configPath, `${configPath}.saved`)
      }
      mkdirSync(configPath)
      expect(await service.getStatus()).toMatchObject({ state: 'error', failureKind: 'read' })
    }
  }
)

/** Installs over the user's settings, so the rolling .bak holds them together with Orca's hooks. */
async function installedBackup(installer: Installer): Promise<string> {
  const configPath = installer.getStatus().configPath
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, USER_SETTINGS)
  await installer.install()
  const installed = readFileSync(configPath, 'utf8')
  writeFileSync(`${configPath}.bak`, installed)
  return installed
}

it.each(INSTALLERS)(
  '%s rebuilds a NUL-filled config from its .bak without rotating that .bak',
  async (_name, installer) => {
    const backup = await installedBackup(installer)
    const configPath = installer.getStatus().configPath
    writeFileSync(configPath, NUL_FILLED)

    expect(installer.getStatus().state).toBe('installed')
    // The .bak already holds Orca's hooks, so only the blank bytes on disk make this write.
    expect((await installer.install()).state).toBe('installed')
    expect(readFileSync(configPath, 'utf8')).toBe(backup)
    expect(readFileSync(`${configPath}.bak`, 'utf8')).toBe(backup)
  }
)

it("leaves a 0-byte config and its .bak untouched, since emptying it may be the user's edit", async () => {
  const backup = await installedBackup(claudeHookService)
  const configPath = claudeHookService.getStatus().configPath
  writeFileSync(configPath, '')

  expect(claudeHookService.getStatus().state).toBe('error')
  expect((await claudeHookService.install()).state).toBe('error')
  expect(readFileSync(configPath, 'utf8')).toBe('')
  expect(readFileSync(`${configPath}.bak`, 'utf8')).toBe(backup)
})

describe('readHooksJsonWithRaw', () => {
  const configPath = (): string => join(home, 'hooks.json')

  it('rebuilds a NUL-filled file from its .bak and keeps the NUL bytes as raw', () => {
    writeFileSync(configPath(), NUL_FILLED)
    writeFileSync(`${configPath()}.bak`, USER_SETTINGS)

    expect(readHooksJsonWithRaw(configPath())).toEqual({
      raw: NUL_FILLED.toString('utf8'),
      config: { userSetting: 'kept' }
    })
  })

  it.each([
    ['no .bak', () => {}],
    ['a blank .bak', () => writeFileSync(`${configPath()}.bak`, NUL_FILLED)],
    ['an unparsable .bak', () => writeFileSync(`${configPath()}.bak`, '{"userSetting":')]
  ])('leaves a blank file unparsable with %s', (_label, writeBackup) => {
    for (const blank of ['', ' \n', NUL_FILLED.toString('utf8')]) {
      expect(parseHooksJsonText(blank)).toBeNull()
      writeFileSync(configPath(), blank)
      writeBackup()
      expect(readHooksJsonWithRaw(configPath())).toEqual({
        raw: blank,
        config: null,
        unparsable: true
      })
    }
  })

  it.skipIf(process.platform === 'win32')('refuses a symlinked .bak', () => {
    const linkTarget = join(home, 'elsewhere.json')
    writeFileSync(linkTarget, USER_SETTINGS)
    symlinkSync(linkTarget, `${configPath()}.bak`)
    writeFileSync(configPath(), NUL_FILLED)

    expect(readHooksJsonWithRaw(configPath()).config).toBeNull()
  })

  it('never reads the .bak of a half-written file', () => {
    const halfWritten = '{"hooks": {}\0\0\0'
    writeFileSync(configPath(), halfWritten)
    writeFileSync(`${configPath()}.bak`, USER_SETTINGS)

    expect(readHooksJsonWithRaw(configPath())).toEqual({
      raw: halfWritten,
      config: null,
      unparsable: true
    })
  })
})

describe('JSONC hook config readers', () => {
  const JSONC_BACKUP = '{\n  // kept\n  "userSetting": "kept"\n}\n'
  const READERS: [string, (path: string) => { text: string | null; config: object } | null][] = [
    ['Devin', readDevinHooksSource],
    ['Muse', readMuseSettingsSource],
    ['ZCode', readZCodeConfigSource]
  ]

  it.each(READERS)('%s edits a NUL-filled file from its .bak text', (_name, read) => {
    const configPath = join(home, 'config.json')
    writeFileSync(configPath, NUL_FILLED)
    writeFileSync(`${configPath}.bak`, JSONC_BACKUP)

    expect(read(configPath)).toEqual({ text: JSONC_BACKUP, config: { userSetting: 'kept' } })
  })

  it.each(READERS)('%s still refuses a NUL-filled file with no .bak', (_name, read) => {
    const configPath = join(home, 'config.json')
    writeFileSync(configPath, NUL_FILLED)

    expect(read(configPath)).toBeNull()
  })
})

describe('Droid and Muse with damaged settings', () => {
  function installDroidHooksFile(): { hooks: string; settings: string } {
    const factory = join(home, '.factory')
    mkdirSync(factory, { recursive: true })
    const hooks = join(factory, 'hooks.json')
    writeFileSync(hooks, '{"Stop":[]}')
    expect(droidHookService.install().state).toBe('installed')
    return { hooks, settings: join(factory, 'settings.json') }
  }

  it('still reports Droid hooks that are live in hooks.json', () => {
    const { hooks, settings } = installDroidHooksFile()
    writeFileSync(settings, '{')
    expect(droidHookService.remove().state).toBe('error')
    expect(droidHookService.getStatus()).toMatchObject({
      state: 'error',
      failureKind: 'parse',
      managedHooksPresent: true,
      additionalConfigPaths: [hooks]
    })
  })

  it('ignores Droid hooks found only in a backup', () => {
    const { hooks, settings } = installDroidHooksFile()
    writeFileSync(`${hooks}.bak`, readFileSync(hooks, 'utf8'))
    writeFileSync(hooks, Buffer.alloc(2))
    writeFileSync(settings, '{')
    const status = droidHookService.getStatus()
    expect(status).toMatchObject({ state: 'error', managedHooksPresent: false })
    expect(status.additionalConfigPaths).toBeUndefined()
  })

  it('does not count leftover Muse commands without a readable settings pointer', () => {
    const { configPath } = museHookService.install()
    writeFileSync(configPath, '{')
    expect(museHookService.getStatus()).toMatchObject({
      state: 'error',
      managedHooksPresent: false,
      failureKind: 'parse'
    })
  })
})
