import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { withAcpSessionOpen } from '../acp/launch/acp-instructions'
import { AcpLaunchGate, withAcpSpawnWindow } from '../acp/launch/acp-launch-gate'
import { deliverDoubaoInstructions, parseDoubaoModelListing } from './doubao-acp-launch-spec'

describe('Doubao ACP launch spec', () => {
  it('starts the ACP server', () => {
    const spec = acpLaunchSpecFor('doubao')
    expect(spec?.command).toBe('doubao')
    expect(spec?.args({ fullAccess: false, pluginDirs: [] })).toEqual(['acp', 'serve'])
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

  it("writes the text into a bot's own home, which every chat there carries", async () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-doubao-home-'))
    writeFileSync(
      join(home, 'bot.json'),
      JSON.stringify({ id: 'bot-1', name: 'Dev', agent: 'doubao', members: [] })
    )
    writeFileSync(join(home, 'AGENTS.md'), '# Dev\n\nYou are Dev, a bot that runs in Orca.\n')

    const launch = await deliverDoubaoInstructions.launch({
      text: 'Always answer in one line.',
      file: async () => join(home, 'instructions.md'),
      folder: async () => home,
      emptyFolder: async () => home,
      env: {},
      cwd: home,
      version: null
    })
    await withAcpSessionOpen(launch ?? {}, home, async () => undefined)

    const written = readFileSync(join(home, 'AGENTS.md'), 'utf8')
    expect(written).toContain('You are Dev, a bot that runs in Orca.')
    expect(written).toMatch(
      /<!-- orca:begin -->\n(?:<!-- orca:restore[^\n]* -->\n)?Always answer in one line\.\n<!-- orca:end -->/
    )
    // The file is what every later turn reads, so no start leaves the previous text behind.
    expect(deliverDoubaoInstructions.eachStart).toBe(true)
  })

  it('refuses a folder no bot owns, which Doubao would reread every turn', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'orca-doubao-open-'))
    const launch = await deliverDoubaoInstructions.launch({
      text: 'Always answer in one line.',
      file: async () => join(cwd, 'instructions.md'),
      folder: async () => cwd,
      emptyFolder: async () => cwd,
      env: {},
      cwd,
      version: null
    })

    expect(launch).toBeNull()
    expect(existsSync(join(cwd, 'AGENTS.md'))).toBe(false)
  })

  it("writes into a tool-free run's own folder, which nothing else reads", async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'orca-doubao-run-'))
    const launch = await deliverDoubaoInstructions.launch({
      text: 'Always answer in one line.',
      file: async () => join(cwd, 'instructions.md'),
      folder: async () => cwd,
      emptyFolder: async () => cwd,
      env: {},
      cwd,
      ownRunFolder: true,
      version: null
    })

    expect(launch).not.toBeNull()
    expect(readFileSync(join(cwd, 'AGENTS.md'), 'utf8')).toContain('Always answer in one line.')
  })

  it("refuses another agent's home", async () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-doubao-other-'))
    writeFileSync(
      join(home, 'bot.json'),
      JSON.stringify({ id: 'bot-2', name: 'Reviewer', agent: 'claude', members: [] })
    )

    const launch = await deliverDoubaoInstructions.launch({
      text: 'Always answer in one line.',
      file: async () => join(home, 'instructions.md'),
      folder: async () => home,
      emptyFolder: async () => home,
      env: {},
      cwd: home,
      version: null
    })

    expect(launch).toBeNull()
    expect(existsSync(join(home, 'AGENTS.md'))).toBe(false)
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
