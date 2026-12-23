import { expect, it } from 'vitest'
import { resolveCopilotUserLaunchArgs } from '../../../../../../../copilot/copilot-acp-user-launch-args'
import { savedArgumentNames, terminalSavedArguments } from './worker-saved-arguments'

const SAVED = [
  '--context',
  'default',
  '--allow-all-tools',
  '--additional-mcp-config={"headers":{"Authorization":"Bearer hunter2"}}',
  '--secret-env-vars',
  'API_KEY=hunter2',
  '-phunter2',
  '--Hunter2',
  '-----BEGIN PRIVATE KEY-----',
  '--',
  '--hunter'
]

it('names saved flags without ever returning a value', () => {
  expect(savedArgumentNames(SAVED)).toEqual([
    '--context',
    '--allow-all-tools',
    '--additional-mcp-config',
    '--secret-env-vars',
    '(redacted)',
    '(redacted)',
    '(redacted)'
  ])
})

it('leaves out flags a Copilot chat does not take', () => {
  expect(savedArgumentNames(resolveCopilotUserLaunchArgs(SAVED))).toEqual([
    '--context',
    '--additional-mcp-config',
    '--secret-env-vars'
  ])
  expect(savedArgumentNames(resolveCopilotUserLaunchArgs(['--allow-all-tools']))).toEqual([])
})

it('reports terminal flags only when the launch accounts for all of them', () => {
  const saved = ['--model', 'old', '--log-level', 'debug']
  expect(terminalSavedArguments([], "'--yolo'")).toEqual([])
  expect(terminalSavedArguments(saved, '--model old --log-level debug')).toEqual([
    '--model',
    '--log-level'
  ])
  expect(terminalSavedArguments(saved, "'--yolo' '--log-level' 'debug'")).toEqual(['--log-level'])
  expect(terminalSavedArguments(saved, '--model old')).toBeUndefined()
  expect(terminalSavedArguments(saved, '--log-level "debug')).toBeUndefined()
})
