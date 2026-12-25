import { expect, it } from 'vitest'
import {
  getActiveWebEnvironmentOrNull,
  registerActiveWebEnvironmentReader
} from './web-active-environment-ref'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

const environment = (id: string): StoredWebRuntimeEnvironment => ({
  id,
  name: id,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: id
})

it('never restores a disposed reader beneath a newer registration', () => {
  const baseline = environment('baseline')
  const first = environment('first')
  const second = environment('second')
  const clearBaseline = registerActiveWebEnvironmentReader(() => baseline)
  const clearFirst = registerActiveWebEnvironmentReader(() => first)
  const clearSecond = registerActiveWebEnvironmentReader(() => second)
  try {
    clearFirst()
    clearFirst()
    expect(getActiveWebEnvironmentOrNull('loaded')).toBe(second)
    clearSecond()
    expect(getActiveWebEnvironmentOrNull('loaded')).toBe(baseline)
  } finally {
    clearSecond()
    clearFirst()
    clearBaseline()
  }
})

it('uses registration identity even when the same callback is registered twice', () => {
  const selected = environment('selected')
  const reader = () => selected
  const disposeFirst = registerActiveWebEnvironmentReader(reader)
  const disposeSecond = registerActiveWebEnvironmentReader(reader)
  try {
    disposeFirst()
    disposeFirst()
    expect(getActiveWebEnvironmentOrNull('loaded')).toBe(selected)
    disposeSecond()
  } finally {
    disposeSecond()
    disposeFirst()
  }
})
