import { describe, expect, it } from 'vitest'
import { portableLaunchArgs, resumeLaunchArgs } from './session-archive-launch-args'

describe('launch flags an archive may carry to another host', () => {
  it('keeps model and effort, and never permission flags', () => {
    expect(
      portableLaunchArgs('--dangerously-skip-permissions --permission-mode plan --model opus')
    ).toBe('--model opus')
    expect(portableLaunchArgs('--effort high')).toBe('--effort high')
  })

  it('refuses everything when any token is outside the list or not a plain value', () => {
    for (const args of [
      '--model opus; rm -rf ~',
      '--model $(id)',
      '--settings /tmp/evil.json',
      '--mcp-config x.json --model opus',
      '--append-system-prompt hi',
      '--model',
      'opus',
      '--model --add-dir',
      '--permission-mode -p',
      '--permission-mode everything'
    ]) {
      expect(portableLaunchArgs(args)).toBeNull()
    }
  })

  it('lets the host model win in either flag form', () => {
    expect(resumeLaunchArgs('--model=sonnet', '--model opus')).toBe('--model=sonnet')
    expect(resumeLaunchArgs('', '--model opus')).toBe('--model opus')
  })
})
