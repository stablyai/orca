import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  listCopilotSessionStoreCandidates,
  resolveCopilotSessionStorePath
} from './copilot-session-store-discovery'

describe('resolveCopilotSessionStorePath', () => {
  it('uses an absolute COPILOT_HOME', () => {
    const home = join('/', 'custom', 'copilot')
    expect(resolveCopilotSessionStorePath({ COPILOT_HOME: home }, '/home/u')).toBe(
      join(home, 'session-store.db')
    )
  })

  it('ignores a relative COPILOT_HOME instead of resolving it against the process cwd', () => {
    expect(resolveCopilotSessionStorePath({ COPILOT_HOME: 'relative/copilot' }, '/home/u')).toBe(
      join('/home/u', '.copilot', 'session-store.db')
    )
  })
})

describe('listCopilotSessionStoreCandidates', () => {
  it('lists the host store first and then each WSL home once', () => {
    const wslHome = '\\\\wsl.localhost\\Ubuntu\\home\\u'
    const candidates = listCopilotSessionStoreCandidates({}, [wslHome, wslHome, '  '], '/home/u')
    expect(candidates).toEqual([
      { path: join('/home/u', '.copilot', 'session-store.db'), origin: 'host' },
      { path: join(wslHome, '.copilot', 'session-store.db'), origin: 'wsl' }
    ])
  })
})
