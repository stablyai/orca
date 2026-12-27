import { expect, it } from 'vitest'
import { canServeInertConnect } from './inert-connect'

it('only short-circuits validated Antigravity file connections without workspace selectors', () => {
  const direct = { ORCA_STRUCTURED_SESSION: '1', ORCA_ACP_DIRECT_MCP_AGENT: 'antigravity' }
  const args = ['mcp', 'connect', 'srv-1', '--agent', 'antigravity']
  expect(canServeInertConnect(args, direct)).toBe(true)
  expect(
    canServeInertConnect(['mcp', 'connect', '--agent=antigravity', 'a "quoted" id'], {
      ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'antigravity'
    })
  ).toBe(true)
  expect(canServeInertConnect(args, {})).toBe(false)
  expect(canServeInertConnect(args, { ORCA_ACP_DIRECT_MCP_AGENT: 'antigravity' })).toBe(false)
  expect(canServeInertConnect(args, { ORCA_STRUCTURED_SESSION: '1' })).toBe(false)
  expect(canServeInertConnect([...args.slice(0, -1), 'codex'], direct)).toBe(false)
  for (const extra of [
    ['--workspace', 'foo'],
    ['--outside-workspace'],
    ['--help'],
    ['-h'],
    ['--'],
    ['--bogus'],
    ['extra'],
    ['--id', 'other'],
    ['--json'],
    ['--agent', 'antigravity']
  ]) {
    expect(canServeInertConnect([...args, ...extra], direct), extra.join(' ')).toBe(false)
  }
})
