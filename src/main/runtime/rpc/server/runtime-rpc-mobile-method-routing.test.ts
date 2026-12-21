import { describe, expect, it } from 'vitest'
import { EXECUTION_HOST_METHODS } from './runtime-rpc-mobile-method-routing'
import { PAIRED_DESKTOP_METHODS } from './runtime-rpc-mobile-paired-desktop-methods'
import { DEFAULT_SCOPE_HOST_METHODS } from './runtime-rpc-mobile-tracker-methods'

describe('mobile RPC method routes', () => {
  it('gives every method exactly one route', () => {
    // The route map is built from these lists in order, so a method listed twice silently takes the last route.
    const seen = new Map<string, string>()
    const duplicates: string[] = []
    const tables = {
      'paired-desktop': PAIRED_DESKTOP_METHODS,
      'default-scope-host': DEFAULT_SCOPE_HOST_METHODS,
      'execution-host': EXECUTION_HOST_METHODS
    }
    for (const [route, methods] of Object.entries(tables)) {
      for (const method of methods) {
        const previous = seen.get(method)
        if (previous) {
          duplicates.push(`${method}: ${previous} and ${route}`)
        }
        seen.set(method, route)
      }
    }
    expect(duplicates).toEqual([])
  })
})
