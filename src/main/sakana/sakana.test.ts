import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { resolveAcpLaunchCommandAsync } from '../acp/launch/acp-launch-command'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { checkAgentLaunchModelPreferences } from '../../shared/agent-launch/choices/agent-launch-model-preferences'
import {
  removeOverriddenAgentSessionArgs,
  resolveAgentSessionOptionLaunch
} from '../../shared/agent-session/options/launch/agent-session-option-launch'
import { parseSakanaHealth } from './sakana-health'

it('selects PATH over the per-user install and finds that install with an empty PATH', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sakana-install-'))
  try {
    const spec = acpLaunchSpecFor('sakana')!
    const name = process.platform === 'win32' ? 'sakana.exe' : 'sakana'
    const fallback = join(home, '.local', 'bin')
    await mkdir(fallback, { recursive: true })
    for (const dir of [home, fallback]) {
      await writeFile(join(dir, name), '', { mode: 0o755 })
    }
    for (const path of [home, '']) {
      const launch = await resolveAcpLaunchCommandAsync(
        spec,
        { HOME: home, PATH: path },
        { dataDirectory: null }
      )
      expect(launch.command).toBe(join(path || fallback, name))
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('accepts only structured local health and drops unrelated fields', () => {
  expect(parseSakanaHealth('sakana doctor')).toBeUndefined()
  expect(
    parseSakanaHealth('{"version":"0.2.1","acp":true,"credentialsConfigured":"false"}')
  ).toBeUndefined()
  expect(
    parseSakanaHealth(
      '{"version":"0.2.1","acp":true,"credentialsConfigured":false,"extra":"ignored"}'
    )
  ).toEqual({
    version: '0.2.1',
    acp: true,
    credentialsConfigured: false
  })
})

it('applies a project override once across CLI aliases and ACP selectors', () => {
  const picks = { model: 'fugu-max-v2.0', effort: 'xhigh' }
  expect(
    removeOverriddenAgentSessionArgs('sakana', picks, [
      '--model=other',
      '--effort',
      'high',
      '--deny-network'
    ])
  ).toEqual(['--deny-network'])
  expect(resolveAgentSessionOptionLaunch('sakana', picks).args).toEqual([
    '--model',
    picks.model,
    '--reasoning-effort',
    'xhigh'
  ])
  expect(checkAgentLaunchModelPreferences({ agent: 'sakana', surface: 'chat', ...picks })).toEqual({
    preferences: picks
  })
  expect(
    checkAgentLaunchModelPreferences({ agent: 'sakana', ...picks, effort: 'invalid' })
  ).toMatchObject({ refusal: { code: 'invalid_argument' } })
  const options = new AcpStructuredOptions(acpLaunchSpecFor('sakana')!.dialect)
  options.adoptSession(
    {
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          type: 'select',
          category: 'model',
          currentValue: picks.model,
          options: [{ value: picks.model, name: picks.model }]
        },
        {
          id: 'reasoning_effort',
          name: 'Reasoning effort',
          type: 'select',
          category: 'thought_level',
          currentValue: 'high',
          options: [
            { value: 'high', name: 'high' },
            { value: 'xhigh', name: 'xhigh' }
          ]
        }
      ]
    },
    'new'
  )
  expect(options.write('effort', 'xhigh')).toEqual({
    method: 'config',
    configId: 'reasoning_effort',
    value: 'xhigh'
  })
  expect(options.read().current).toMatchObject({ model: picks.model, effort: 'high' })
})
