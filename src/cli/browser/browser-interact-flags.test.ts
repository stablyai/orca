import { describe, expect, it } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { BROWSER_INTERACT_HANDLERS } from './browser-interact'
import {
  getOptionalElementTargetFlag,
  getOptionalMouseClickButtonFlag
} from './browser-interact-flags'

describe('getOptionalMouseClickButtonFlag', () => {
  it('rejects an empty button instead of letting the runtime click left', () => {
    expect(() => getOptionalMouseClickButtonFlag(new Map([['button', '']]))).toThrow(
      '--button must be one of: left, right, middle'
    )
  })
})

describe('getOptionalElementTargetFlag', () => {
  it('rejects an empty --element instead of reading the whole page', () => {
    expect(() => getOptionalElementTargetFlag(new Map([['element', '']]))).toThrow(
      'Missing value for --element'
    )
  })

  it('rejects an empty --selector instead of reading the whole page', () => {
    expect(() => getOptionalElementTargetFlag(new Map([['selector', '']]))).toThrow(
      'Missing value for --selector'
    )
  })

  it('still reads the page when no element flag is given', () => {
    expect(getOptionalElementTargetFlag(new Map())).toBeUndefined()
  })
})

function outdatedRuntimeClient(): RuntimeClient {
  const client = {
    isRemote: true,
    call: async (method: string) => {
      if (method === 'status.get') {
        return { result: { capabilities: [] } }
      }
      throw new Error(`unexpected ${method}`)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only read isRemote and call status.get on this path.
  return client as unknown as RuntimeClient
}

describe('outdated runtime mouse fallback hints', () => {
  const flags = new Map([
    ['x', '10'],
    ['y', '20'],
    ['page', 'page-1'],
    ['environment', 'build-box']
  ])
  const context = { flags, client: outdatedRuntimeClient(), cwd: process.cwd(), json: true }

  it('keeps the selected server on positioned mouse down and up hints', async () => {
    await expect(BROWSER_INTERACT_HANDLERS['mouse down']!(context)).rejects.toThrow(
      'run `orca browser mouse move --environment build-box` first'
    )
    await expect(BROWSER_INTERACT_HANDLERS['mouse up']!(context)).rejects.toThrow(
      'run `orca browser mouse move --environment build-box` first'
    )
  })

  it('keeps the selected server on the atomic mouse click fallback hints', async () => {
    await expect(BROWSER_INTERACT_HANDLERS['mouse click']!(context)).rejects.toThrow(
      'use `orca browser mouse move --environment build-box`, `orca browser mouse down --environment build-box`, and `orca browser mouse up --environment build-box`'
    )
  })

  it('leaves the fallback hints unchanged without a selected server', async () => {
    const localFlags = new Map([
      ['x', '10'],
      ['y', '20'],
      ['page', 'page-1']
    ])
    await expect(
      BROWSER_INTERACT_HANDLERS['mouse down']!({ ...context, flags: localFlags })
    ).rejects.toThrow('run `orca browser mouse move` first')
    await expect(
      BROWSER_INTERACT_HANDLERS['mouse click']!({ ...context, flags: localFlags })
    ).rejects.toThrow(
      'use `orca browser mouse move`, `orca browser mouse down`, and `orca browser mouse up`'
    )
  })
})
