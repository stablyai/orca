import { expect, it } from 'vitest'
import { QODER_CN_LAUNCH_SPEC } from './qoder-cn-acp-launch-spec'

it('carries the chat model on the launch line instead of switching it over ACP', () => {
  expect(QODER_CN_LAUNCH_SPEC.launchesWithModel).toBe(true)
  expect(QODER_CN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--acp'])
  expect(
    QODER_CN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [], model: 'Auto' })
  ).toEqual(['--acp', '--model', 'Auto'])
})
