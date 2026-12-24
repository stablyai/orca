import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { withAcpSessionOpen } from '../acp/launch/acp-instructions'
import { DOUBAO_ACP_DIALECT } from '../acp/acp-dialects/doubao-dialect'
import { AcpLaunchGate, withAcpSpawnWindow } from '../acp/launch/acp-launch-gate'
import {
  deliverDoubaoInstructions,
  doubaoDataDirectory,
  parseDoubaoModelListing
} from './doubao-acp-launch-spec'

describe('Doubao ACP launch spec', () => {
  it('starts the ACP server and declares its full ACP surface', () => {
    const spec = acpLaunchSpecFor('doubao')
    expect(spec?.command).toBe('doubao')
    expect(spec?.args({ fullAccess: false, pluginDirs: [] })).toEqual(['acp', 'serve'])
    expect(spec?.env).toEqual({ DOUBAO_CLI_NO_UPDATE_CHECK: '1' })
    expect(spec?.dialect).toBe(DOUBAO_ACP_DIALECT)
    expect(spec?.loginCommand).toEqual(['doubao', 'login'])
    expect(spec?.minimumVersions).toEqual(['2.39.2'])
    expect(spec?.absoluteMcpCommands).toBe(true)
    expect(spec?.compaction).toBe(true)
    expect(spec?.keepsEverySession).toBe(true)
    expect(spec?.permissionModeConfig).toEqual({
      values: { ask: 'ask_always', auto: 'ask_risky', 'full-access': 'always_allow' },
      reopenReportsEnforcedMode: true,
      checkAutoOffered: true
    })
    expect(spec?.instructionsInWorkspace).toBe(true)
    expect(spec?.sessionHistory.rowAgents).toEqual([])
    expect(spec?.sessionHistory.resumeAgents).toEqual(['doubao'])
  })

  it('finds the CLI data folder for this platform', () => {
    const home = '/home/user'
    const dataDir = doubaoDataDirectory({}, home)
    if (process.platform === 'darwin') {
      expect(dataDir).toBe(join(home, 'Library', 'Application Support', 'doubao_cli'))
    } else if (process.platform === 'win32') {
      expect(dataDir).toBe(join(home, 'AppData', 'Local', 'doubao_cli'))
    } else {
      expect(dataDir).toBe(join(home, '.local', 'share', 'doubao_cli'))
    }
  })

  it('includes npm global bin folders in install directories', () => {
    const spec = acpLaunchSpecFor('doubao')
    const dirs = spec?.installDirectories({ env: {}, homePath: '/home/user' })
    if (process.platform === 'win32') {
      expect(dirs).toEqual([join('/home/user', 'AppData', 'Roaming', 'npm')])
    } else {
      expect(dirs).toEqual([
        join('/home/user', '.local', 'bin'),
        join('/home/user', '.npm-global', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin'
      ])
    }
  })

  it('reads the model listing past its progress lines', () => {
    const listing = {
      type: 'result',
      subtype: 'success',
      result: {
        type: 'model_list',
        models: [
          {
            id: '9',
            name: 'Auto',
            is_default: true,
            efforts: ['low', 'high'],
            default_effort: 'medium'
          },
          {
            id: 'person-glm-5-4',
            name: 'GLM 5.4',
            is_default: false,
            efforts: ['high'],
            default_effort: 'high'
          }
        ]
      }
    }
    const stdout = [
      '正在拉取必要资源，请稍后...',
      '[cli-chat] {"level":"info","eventName":"cli_task_started"}',
      JSON.stringify(listing)
    ].join('\n')
    const models = parseDoubaoModelListing(stdout)
    expect(models.map((model) => [model.id, model.label, model.isDefault])).toEqual([
      ['9', 'Auto', true],
      ['person-glm-5-4', 'GLM 5.4', false]
    ])
    expect(models[0]?.efforts.map((effort) => effort.value)).toEqual(['low', 'high'])
    expect(models[0]?.defaultEffort).toBe('medium')
  })

  it('returns no models when the listing never arrives', () => {
    expect(parseDoubaoModelListing('error: not signed in')).toEqual([])
  })

  it("writes the text into any chat folder's AGENTS.md, keeping the user's text", async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'orca-doubao-chat-'))
    writeFileSync(join(cwd, 'AGENTS.md'), '# Project\n\nKeep these notes.\n')

    const launch = await deliverDoubaoInstructions.launch({
      text: 'Always answer in one line.',
      file: async () => join(cwd, 'instructions.md'),
      folder: async () => cwd,
      emptyFolder: async () => cwd,
      env: {},
      cwd,
      version: null
    })
    await withAcpSessionOpen(launch ?? {}, cwd, async () => undefined)

    const written = readFileSync(join(cwd, 'AGENTS.md'), 'utf8')
    expect(written).toContain('Keep these notes.')
    expect(written).toMatch(
      /<!-- orca:begin -->\n(?:<!-- orca:restore[^\n]* -->\n)?Always answer in one line\.\n<!-- orca:end -->/
    )
    // The file is what every later turn reads, so no start leaves the previous text behind.
    expect(deliverDoubaoInstructions.eachStart).toBe(true)
  })

  it('replaces the previous Orca block on the next start', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'orca-doubao-restart-'))
    const launchText = (text: string) =>
      deliverDoubaoInstructions.launch({
        text,
        file: async () => join(cwd, 'instructions.md'),
        folder: async () => cwd,
        emptyFolder: async () => cwd,
        env: {},
        cwd,
        version: null
      })
    await launchText('First rules.')
    await launchText('Second rules.')

    const written = readFileSync(join(cwd, 'AGENTS.md'), 'utf8')
    expect(written).toContain('Second rules.')
    expect(written).not.toContain('First rules.')
  })

  it('reads resume flags the way the CLI accepts them', () => {
    const parse = acpLaunchSpecFor('doubao')?.sessionHistory.parseResumeArgs
    expect(parse?.(['-c'])).toEqual({ target: null, scope: 'cwd' })
    expect(parse?.(['--continue'])).toEqual({ target: null, scope: 'cwd' })
    expect(parse?.(['--resume'])).toEqual({ target: null, opensPicker: true })
    expect(parse?.(['--resume', '12345'])).toEqual({ target: '12345' })
    expect(parse?.(['--resume', '--model', '9'])).toEqual({ target: null, opensPicker: true })
    expect(parse?.(['-p', 'hello'])).toBeNull()
    expect(parse?.(['-p', 'resume'])).toBeNull()
  })

  it('serializes cold starts on the shared login', async () => {
    const spec = acpLaunchSpecFor('doubao')
    expect(spec?.launchGate).toBeInstanceOf(AcpLaunchGate)
    const gate = spec?.launchGate
    const order: string[] = []
    let firstEntered!: () => void
    const entered = new Promise<void>((resolve) => {
      firstEntered = resolve
    })
    let secondQueued!: () => void
    const queued = new Promise<void>((resolve) => {
      secondQueued = resolve
    })
    const open = (name: string, onOpen: () => void, until: Promise<void> | null) =>
      withAcpSpawnWindow(
        gate,
        undefined,
        undefined,
        () => {},
        async (release) => {
          order.push(`${name}:enter`)
          onOpen()
          await until
          order.push(`${name}:leave`)
          release()
        }
      )

    const first = open('first', firstEntered, queued)
    await entered
    const second = open('second', () => {}, null)
    secondQueued()
    await Promise.all([first, second])

    expect(order).toEqual(['first:enter', 'first:leave', 'second:enter', 'second:leave'])
  })
})
