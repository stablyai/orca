import { describe, expect, it } from 'vitest'
import { gajaeCodeUserHome, resolveGajaeCodeHomeForEnv } from './gajae-code-configured-model'

describe('resolveGajaeCodeHomeForEnv', () => {
  it('uses the account home by default', () => {
    expect(resolveGajaeCodeHomeForEnv({}, '/Users/dev', 'darwin')).toBe('/Users/dev/.gjc/agent')
  })

  it('requires an absolute account override and keeps the config root under home', () => {
    expect(
      resolveGajaeCodeHomeForEnv({ GJC_CODING_AGENT_DIR: '/tmp/gjc home' }, '/Users/dev', 'darwin')
    ).toBe('/tmp/gjc home')
    expect(
      resolveGajaeCodeHomeForEnv({ GJC_CODING_AGENT_DIR: '../relative' }, '/Users/dev', 'darwin')
    ).toBe('/Users/dev/.gjc/agent')
    expect(
      resolveGajaeCodeHomeForEnv({ GJC_CONFIG_DIR: '.gjc-nightly' }, '/Users/dev', 'darwin')
    ).toBe('/Users/dev/.gjc-nightly/agent')
    expect(
      resolveGajaeCodeHomeForEnv({ GJC_CONFIG_DIR: '../escape' }, '/Users/dev', 'darwin')
    ).toBe('/Users/dev/.gjc/agent')
    expect(resolveGajaeCodeHomeForEnv({}, 'C:\\Users\\dev', 'win32')).toBe(
      'C:\\Users\\dev\\.gjc\\agent'
    )
  })
})

describe('gajaeCodeUserHome', () => {
  it('reads the home GJC does: USERPROFILE on Windows, HOME elsewhere', () => {
    const env = { HOME: '/msys/home/dev', USERPROFILE: 'C:\\Users\\dev' }
    expect(gajaeCodeUserHome(env, 'win32')).toBe('C:\\Users\\dev')
    expect(gajaeCodeUserHome(env, 'linux')).toBe('/msys/home/dev')
  })
})
