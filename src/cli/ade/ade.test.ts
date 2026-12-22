import { describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'

const state = vi.hoisted(() => ({
  observed: null as Record<string, string | undefined> | null,
  staged: vi.fn(async (input: Record<string, unknown>) => input)
}))

vi.mock('../accounts/account.js', () => ({
  ACCOUNT_HANDLERS: {
    'account list': async () => {
      state.observed = {
        ORCA_USER_DATA_PATH: process.env.ORCA_USER_DATA_PATH,
        CODEX_HOME: process.env.CODEX_HOME,
        CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
        PERSISTANT_ADE_ROOT: process.env.PERSISTANT_ADE_ROOT
      }
    }
  }
}))

vi.mock('./ade-service', () => ({
  checkAdePort: vi.fn(),
  installAdeService: vi.fn(),
  readAdeServiceStatus: vi.fn(),
  renderAdeSystemdUnit: vi.fn(),
  stageAdeRuntime: state.staged,
  uninstallAdeService: vi.fn()
}))

import { ADE_HANDLERS } from './ade'

describe('Persistant ADE command environment delegation', () => {
  it('isolates account commands and restores the caller environment', async () => {
    const previous = process.env.ORCA_USER_DATA_PATH
    process.env.ORCA_USER_DATA_PATH = '/caller/orca'
    try {
      await ADE_HANDLERS['ade account list']({
        flags: new Map([['root', '/tmp/persistant-ade-test']]),
        client: {} as HandlerContext['client'],
        cwd: '/tmp',
        json: true
      })
      expect(state.observed).toEqual({
        ORCA_USER_DATA_PATH: '/tmp/persistant-ade-test/data',
        CODEX_HOME: '/tmp/persistant-ade-test/provider-home/.codex',
        CLAUDE_CONFIG_DIR: '/tmp/persistant-ade-test/provider-home/.claude',
        PERSISTANT_ADE_ROOT: '/tmp/persistant-ade-test'
      })
      expect(process.env.ORCA_USER_DATA_PATH).toBe('/caller/orca')
    } finally {
      if (previous === undefined) {
        delete process.env.ORCA_USER_DATA_PATH
      } else {
        process.env.ORCA_USER_DATA_PATH = previous
      }
    }
  })

  it('keeps the saved ADE root after HOME switches to provider-home', async () => {
    const previous = {
      HOME: process.env.HOME,
      PERSISTANT_ADE_HOME: process.env.PERSISTANT_ADE_HOME,
      PERSISTANT_ADE_ROOT: process.env.PERSISTANT_ADE_ROOT
    }
    process.env.HOME = '/home/alice/.persistant-ade/provider-home'
    process.env.PERSISTANT_ADE_HOME = '/home/alice'
    process.env.PERSISTANT_ADE_ROOT = '/home/alice/.persistant-ade'
    try {
      await ADE_HANDLERS['ade runtime stage']({
        flags: new Map([['source', '/tmp/orcad.js']]),
        client: {} as HandlerContext['client'],
        cwd: '/tmp',
        json: true
      })
      expect(state.staged).toHaveBeenCalledWith(
        expect.objectContaining({
          homeDir: '/home/alice',
          rootDir: '/home/alice/.persistant-ade',
          runtimeDir: '/home/alice/.persistant-ade/runtime',
          sourceEntry: '/tmp/orcad.js'
        })
      )
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[name]
        } else {
          process.env[name] = value
        }
      }
      state.staged.mockClear()
    }
  })
})
