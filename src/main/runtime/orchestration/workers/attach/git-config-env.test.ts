import { describe, expect, it } from 'vitest'
import { mergeLaunchEnv } from './git-config-env'

describe('mergeLaunchEnv', () => {
  it("keeps both sides' git config entries, renumbered, and lets the second win plain variables", () => {
    const guard = {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: '/guard/hooks',
      TMPDIR: '/guard/tmp'
    }
    const gateway = {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'url.https://gateway/.insteadOf',
      GIT_CONFIG_VALUE_0: 'https://forge/',
      GIT_CONFIG_KEY_1: 'http.extraHeader',
      GIT_CONFIG_VALUE_1: 'Authorization: x',
      TMPDIR: '/gateway/tmp'
    }
    expect(mergeLaunchEnv(guard, gateway)).toEqual({
      TMPDIR: '/gateway/tmp',
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: '/guard/hooks',
      GIT_CONFIG_KEY_1: 'url.https://gateway/.insteadOf',
      GIT_CONFIG_VALUE_1: 'https://forge/',
      GIT_CONFIG_KEY_2: 'http.extraHeader',
      GIT_CONFIG_VALUE_2: 'Authorization: x'
    })
  })
})
