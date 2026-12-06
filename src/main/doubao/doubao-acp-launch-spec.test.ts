import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { withAcpSessionOpen } from '../acp/launch/acp-instructions'
import { deliverDoubaoInstructions } from '../acp/launch/acp-instructions'
import { AcpLaunchGate, withAcpSpawnWindow } from '../acp/launch/acp-launch-gate'
import { parseDoubaoModelListing } from './doubao-acp-launch-spec'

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

  it('leaves the folder AGENTS.md alone, which Doubao rereads every turn', async () => {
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

    await withAcpSessionOpen(launch ?? {}, cwd, async () => undefined)

    expect(existsSync(join(cwd, 'AGENTS.md'))).toBe(false)
  })

  it('serializes cold starts on the shared login', async () => {
    const spec = acpLaunchSpecFor('doubao')
    expect(spec?.launchGate).toBeInstanceOf(AcpLaunchGate)
    const gate = spec?.launchGate
    const order: string[] = []
    const start = (name: string, holdMs: number) =>
      withAcpSpawnWindow(
        gate,
        undefined,
        undefined,
        () => {},
        async (release) => {
          order.push(`${name}:enter`)
          await new Promise((resolve) => setTimeout(resolve, holdMs))
          order.push(`${name}:leave`)
          release()
        }
      )

    await Promise.all([start('first', 20), start('second', 0)])

    expect(order).toEqual(['first:enter', 'first:leave', 'second:enter', 'second:leave'])
  })
})
