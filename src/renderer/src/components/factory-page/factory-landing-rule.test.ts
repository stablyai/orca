import { describe, expect, it } from 'vitest'
import { normalizeFeatureTipIds } from '../../../../shared/feature-education/feature-tips'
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

  it('keeps the landed marker through persistence, and never lands again', () => {
    expect(normalizeFeatureTipIds(['factory-default-landing'])).toEqual(['factory-default-landing'])
    const start = {
      activeView: 'terminal',
      activeModal: 'none',
      activeWorktreeId: 'a',
      landedBefore: true
    }
    expect(shouldLandOnFactory(start, start)).toBe(false)
  })

  it('only takes over an untouched terminal view', () => {
    const start = {
      activeView: 'terminal',
      activeModal: 'none',
      activeWorktreeId: 'a',
      landedBefore: false
    }
    expect(shouldLandOnFactory(start, start)).toBe(true)
    expect(shouldLandOnFactory(start, { ...start, activeView: 'tasks' })).toBe(false)
    expect(shouldLandOnFactory(start, { ...start, activeModal: 'settings' })).toBe(false)
    expect(shouldLandOnFactory(start, { ...start, activeWorktreeId: 'b' })).toBe(false)
  })
})
