import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { resolveCheckTerminalHandle } from './resolve-check-handle'

function runtimeFor(handles: string[], truncated = false): OrcaRuntimeService {
  const runtime = {
    getTerminalPaneKey: vi.fn(() => null),
    listTerminals: vi.fn(async () => ({
      terminals: handles.map((handle) => ({ handle })),
      truncated
    }))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only these two members.
  return runtime as unknown as OrcaRuntimeService
}

it('resolves a unique terminal prefix and leaves an ambiguous one alone', async () => {
  expect(
    await resolveCheckTerminalHandle(runtimeFor(['term_abc-1', 'term_def-2']), 'term_abc')
  ).toBe('term_abc-1')
  expect(
    await resolveCheckTerminalHandle(runtimeFor(['term_abc-1', 'term_abc-2']), 'term_abc')
  ).toBe('term_abc')
  expect(await resolveCheckTerminalHandle(runtimeFor(['term_abc-1']), 'term_xyz')).toBe('term_xyz')
})

it('does not guess a prefix from a truncated terminal list', async () => {
  expect(await resolveCheckTerminalHandle(runtimeFor(['term_abc-1'], true), 'term_abc')).toBe(
    'term_abc'
  )
})

it('leaves a live exact handle untouched without listing terminals', async () => {
  const runtime = runtimeFor([])
  vi.mocked(runtime.getTerminalPaneKey).mockReturnValue('pane-1')
  expect(await resolveCheckTerminalHandle(runtime, 'term_live')).toBe('term_live')
  expect(runtime.listTerminals).not.toHaveBeenCalled()
})

it('leaves mailbox handles untouched without listing terminals', async () => {
  const runtime = runtimeFor([])
  expect(await resolveCheckTerminalHandle(runtime, 'run:run-1')).toBe('run:run-1')
  expect(await resolveCheckTerminalHandle(runtime, 'dispatch:dispatch-1')).toBe(
    'dispatch:dispatch-1'
  )
  expect(runtime.listTerminals).not.toHaveBeenCalled()
})
