import { describe, expect, it } from 'vitest'
import { QODER_LAUNCH_SPEC } from './qoder-acp-launch-spec'

describe('QODER_LAUNCH_SPEC', () => {
  it('forwards only --context-window from user launch arguments', () => {
    expect(
      QODER_LAUNCH_SPEC.userLaunchArgs?.(
        ['--dangerously-skip-permissions', '--context-window', '1000000', '--model', 'dfmodel'],
        {},
        '/work'
      )
    ).toEqual(['--context-window', '1000000'])
    expect(
      QODER_LAUNCH_SPEC.userLaunchArgs?.(['--context-window=1000000', '--yolo'], {}, '/work')
    ).toEqual(['--context-window', '1000000'])
    expect(
      QODER_LAUNCH_SPEC.userLaunchArgs?.(
        ['--context-window', '--dangerously-skip-permissions', '--context-window='],
        {},
        '/work'
      )
    ).toEqual([])
    expect(
      QODER_LAUNCH_SPEC.userLaunchArgs?.(
        ['--context-window=--invalid-option', '--context-window=0', '--context-window=1m'],
        {},
        '/work'
      )
    ).toEqual([])
  })
})
