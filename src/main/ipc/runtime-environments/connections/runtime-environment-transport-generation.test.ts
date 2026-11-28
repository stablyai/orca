import { describe, expect, it } from 'vitest'
import {
  advanceRuntimeEnvironmentTransportGeneration,
  getRuntimeEnvironmentTransportGeneration,
  onRuntimeEnvironmentTransportGenerationRetired,
  retireRuntimeEnvironmentTransportGenerations
} from './runtime-environment-transport-generation'

describe('retiring removed servers’ transport generations', () => {
  it('never changes the generation a live server’s streams captured', () => {
    advanceRuntimeEnvironmentTransportGeneration('live')
    const captured = getRuntimeEnvironmentTransportGeneration('live')
    const removed = Array.from({ length: 600 }, (_, index) => `removed-${index}`)
    for (const environmentId of removed) {
      advanceRuntimeEnvironmentTransportGeneration(environmentId)
      retireRuntimeEnvironmentTransportGenerations(new Set([environmentId]))
    }

    expect(getRuntimeEnvironmentTransportGeneration('live')).toBe(captured)
  })

  it('moves the generation a holder captured as the default when the server is removed', () => {
    const captured = getRuntimeEnvironmentTransportGeneration('never-connected')

    retireRuntimeEnvironmentTransportGenerations(new Set(['never-connected']))

    expect(getRuntimeEnvironmentTransportGeneration('never-connected')).not.toBe(captured)
  })

  it('tells every listener even when an earlier one throws, then reports the failure', () => {
    const heard: string[] = []
    const stops = [
      onRuntimeEnvironmentTransportGenerationRetired(() => {
        throw new Error('stream close failed')
      }),
      onRuntimeEnvironmentTransportGenerationRetired((ids) => heard.push(...ids))
    ]

    expect(() => retireRuntimeEnvironmentTransportGenerations(new Set(['removed']))).toThrow(
      'stream close failed'
    )
    expect(heard).toEqual(['removed'])
    stops.forEach((stop) => stop())
  })
})
