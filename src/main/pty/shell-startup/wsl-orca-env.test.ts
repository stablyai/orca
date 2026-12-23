import { expect, it, vi } from 'vitest'

vi.mock('../../providers/local-pty/local-pty-shell-ready-wrapper-root', () => ({
  getShellReadyWrapperRoot: () => '/wrapper-root'
}))

import { addOrcaWslInteropEnv } from './wsl-orca-env'

function wslenvFor(env: Record<string, string>): string[] {
  addOrcaWslInteropEnv(env)
  return (env.WSLENV ?? '').split(':').filter(Boolean)
}

it('forwards ORCA_TERM_PROGRAM but keeps the default TERM_PROGRAM local to the host', () => {
  const entries = wslenvFor({ TERM_PROGRAM: 'Orca', ORCA_TERM_PROGRAM: 'Orca' })
  expect(entries).toContain('ORCA_TERM_PROGRAM/u')
  expect(entries).not.toContain('TERM_PROGRAM/u')
})

it('forwards the Grok xterm.js TERM_PROGRAM brand into the WSL guest', () => {
  const entries = wslenvFor({ TERM_PROGRAM: 'vscode', ORCA_TERM_PROGRAM: 'Orca' })
  expect(entries).toContain('TERM_PROGRAM/u')
  expect(entries).toContain('ORCA_TERM_PROGRAM/u')
})
