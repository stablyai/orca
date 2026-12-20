import { describe, expect, it } from 'vitest'
import { isFactoryEngineConfigured, shouldLandOnFactory } from './factory-landing-rule'

describe('factory landing rule', () => {
  it('needs an engine URL, alone or in an organisation', () => {
    expect(isFactoryEngineConfigured({ engineUrl: ' ', organisations: '' })).toBe(false)
    expect(isFactoryEngineConfigured({ organisations: '[{"name":"a"}]' })).toBe(false)
    expect(isFactoryEngineConfigured({ organisations: 'not json' })).toBe(false)
    expect(isFactoryEngineConfigured({ engineUrl: 'http://engine.test' })).toBe(true)
    expect(
      isFactoryEngineConfigured({ organisations: '[{"engineUrl":"http://engine.test"}]' })
    ).toBe(true)
  })

  it('only takes over an untouched terminal view', () => {
    const start = { activeView: 'terminal', activeModal: 'none', activeWorktreeId: 'a' }
    expect(shouldLandOnFactory(start, start)).toBe(true)
    expect(shouldLandOnFactory(start, { ...start, activeView: 'tasks' })).toBe(false)
    expect(shouldLandOnFactory(start, { ...start, activeModal: 'settings' })).toBe(false)
    expect(shouldLandOnFactory(start, { ...start, activeWorktreeId: 'b' })).toBe(false)
  })
})
