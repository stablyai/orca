import { expect, it } from 'vitest'
import { acpAdoptsLaunchModel, acpLaunchModel } from '../acp/launch/acp-launch-model'
import { QODER_CN_LAUNCH_SPEC } from './qoder-cn-acp-launch-spec'

it('carries the chat model on the launch line instead of switching it over ACP', () => {
  expect(QODER_CN_LAUNCH_SPEC.launchesWithModel).toBe(true)
  expect(QODER_CN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--acp'])
  expect(
    QODER_CN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [], model: 'Auto' })
  ).toEqual(['--acp', '--model', 'Auto'])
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
