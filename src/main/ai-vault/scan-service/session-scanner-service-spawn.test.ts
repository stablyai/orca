import { describe, expect, it } from 'vitest'
import { aiVaultServiceExecArgv } from './session-scanner-service-spawn'

describe('aiVaultServiceExecArgv', () => {
  it('applies --smol memory bound under Bun by default and relaxes it after OOM', () => {
    expect(aiVaultServiceExecArgv({ afterOutOfMemory: false, isBun: true })).toEqual(['--smol'])
    expect(aiVaultServiceExecArgv({ afterOutOfMemory: true, isBun: true })).toEqual([])
  })

  it('applies V8 heap limits under Node', () => {
    const normal = aiVaultServiceExecArgv({ afterOutOfMemory: false, isBun: false })
    expect(normal).toEqual(['--max-semi-space-size=4', '--max-old-space-size=256'])

    const afterOom = aiVaultServiceExecArgv({ afterOutOfMemory: true, isBun: false })
    expect(afterOom[0]).toBe('--max-semi-space-size=4')
    expect(afterOom[1]).toMatch(/^--max-old-space-size=\d+$/)
  })
})
