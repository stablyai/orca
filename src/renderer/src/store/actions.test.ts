import { describe, expect, it, vi } from 'vitest'
import { APP_STORE_ACTION_KEYS } from '../../../../config/oxlint-plugins/app-store-action-keys.mjs'
import { appStoreActions } from './actions'
import { useAppStore } from './index'

describe('appStoreActions', () => {
  it('returns stable identity and delegates to live store actions without subscribing', () => {
    const first = appStoreActions.setSortBy
    const second = appStoreActions.setSortBy
    expect(first).toBe(second)
    expect(first.name).toBe('setSortBy')

    let listeners = 0
    const unsub = useAppStore.subscribe(() => {
      listeners += 1
    })
    const spy = vi.fn()
    const original = useAppStore.getState().openModal
    try {
      useAppStore.setState({ openModal: spy })
      appStoreActions.openModal('add-repo')
      expect(spy).toHaveBeenCalledTimes(1)
      expect(spy).toHaveBeenCalledWith('add-repo')
      expect(listeners).toBe(1)
    } finally {
      unsub()
      useAppStore.setState({ openModal: original })
    }
  })

  it('supports object spread and enumeration while remaining non-thenable and read-only', () => {
    expect(Reflect.get(appStoreActions, 'then')).toBeUndefined()
    expect(Reflect.get(appStoreActions, 'toJSON')).toBeUndefined()
    expect(Reflect.get(appStoreActions, Symbol.toStringTag)).toBeUndefined()
    expect('openModal' in appStoreActions).toBe(true)
    expect('settings' in appStoreActions).toBe(false)
    expect('then' in appStoreActions).toBe(false)
    expect(Reflect.set(appStoreActions, 'openModal', vi.fn())).toBe(false)
    expect(Reflect.deleteProperty(appStoreActions, 'openModal')).toBe(false)

    const spread = { ...appStoreActions }
    expect(spread.openModal).toBe(appStoreActions.openModal)
    expect(Object.keys(appStoreActions)).toContain('openModal')
    expect(Object.keys(appStoreActions)).not.toContain('settings')
  })

  it('keeps APP_STORE_ACTION_KEYS aligned with live function keys on useAppStore', () => {
    const state = useAppStore.getState()
    const nonFunctions: string[] = []
    for (const key of APP_STORE_ACTION_KEYS) {
      if (typeof Reflect.get(state, key) !== 'function') {
        nonFunctions.push(key)
      }
    }
    expect(nonFunctions).toEqual([])
    const liveFunctionKeys = Object.keys(state).filter(
      (k) => typeof Reflect.get(state, k) === 'function' && k !== 'getTerminalTabOwnerWorktreeId'
    )
    const missingFromLintSet = liveFunctionKeys.filter((k) => !APP_STORE_ACTION_KEYS.has(k))
    expect(missingFromLintSet).toEqual([])
  })
})
