import { expect, it } from 'vitest'
import type { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import {
  acpAdoptsLaunchModel,
  acpLaunchModel,
  acpRunningLaunchModel
} from '../acp/launch/acp-launch-model'
import { QODER_CN_LAUNCH_SPEC } from './qoder-cn-acp-launch-spec'

function options(
  running: string | undefined,
  models: { id: string; label: string }[]
): Pick<AcpStructuredOptions, 'read' | 'runningModelId'> {
  return {
    read: () => ({ models }),
    runningModelId: (model: string) => (model === running ? running : undefined)
  } as unknown as Pick<AcpStructuredOptions, 'read' | 'runningModelId'>
}

it('carries the chat model on the launch line instead of switching it over ACP', () => {
  expect(QODER_CN_LAUNCH_SPEC.launchesWithModel).toBe(true)
  expect(QODER_CN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--acp'])
  expect(QODER_CN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [], model: 'Auto' })).toEqual([
    '--acp',
    '--model',
    'Auto'
  ])
})

it('carries the chat model when reopening an earlier qoder-cn session too', () => {
  expect(QODER_CN_LAUNCH_SPEC.launchesWithModelOnResume).toBe(true)
  expect(acpLaunchModel(QODER_CN_LAUNCH_SPEC, true, 'Auto')).toBe('Auto')
  expect(acpAdoptsLaunchModel(QODER_CN_LAUNCH_SPEC, 'load')).toBe(true)
  expect(acpAdoptsLaunchModel(QODER_CN_LAUNCH_SPEC, 'resume')).toBe(true)
})

it('leaves a resumed chat to the CLI when its spec has not opted in', () => {
  const spec = { launchesWithModel: true as const }
  expect(acpLaunchModel(spec, false, 'Auto')).toBe('Auto')
  expect(acpLaunchModel(spec, true, 'Auto')).toBeUndefined()
  expect(acpAdoptsLaunchModel(spec, 'new')).toBe(true)
  expect(acpAdoptsLaunchModel(spec, 'load')).toBe(false)
})

it('adopts a qoder-cn launch model only when the session reports it running', () => {
  const listed = [
    { id: 'auto', label: 'Auto (default)' },
    { id: 'qwen-max', label: 'Qwen Max' }
  ]
  expect(QODER_CN_LAUNCH_SPEC.launchModelAdoptedWhenRunning).toBe(true)
  expect(acpRunningLaunchModel(QODER_CN_LAUNCH_SPEC, options('auto', listed), 'auto')).toBe('auto')
  expect(acpRunningLaunchModel(QODER_CN_LAUNCH_SPEC, options('auto', listed), 'Auto')).toBe('auto')
  expect(
    acpRunningLaunchModel(QODER_CN_LAUNCH_SPEC, options('qwen-max', listed), 'Auto')
  ).toBeUndefined()
  expect(
    acpRunningLaunchModel(QODER_CN_LAUNCH_SPEC, options(undefined, listed), 'Auto')
  ).toBeUndefined()
  for (const running of ['a', 'b']) {
    expect(
      acpRunningLaunchModel(
        QODER_CN_LAUNCH_SPEC,
        options(running, [
          { id: 'a', label: 'Same' },
          { id: 'b', label: 'Same' }
        ]),
        'Same'
      )
    ).toBeUndefined()
  }
})
