import { expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { appliedSavedArguments, savedArgumentNames } from './worker-saved-arguments'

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

it("names a copy's own saved Arguments, not its base agent's", () => {
  const settings = {
    agentDefaultArgs: { copilot: '--context default' },
    agentCopies: [
      { id: 'copilot.work', name: 'Work', agent: 'copilot', args: '--secret-env-vars KEY' }
    ]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the function reads only the settings store.
  const runtime = {
    parts: { host: { requireStore: () => ({ getSettings: () => settings }) } }
  } as unknown as OrcaRuntimeService
  const names = (agentCopy?: string) =>
    appliedSavedArguments({
      runtime,
      agent: 'copilot',
      chat: true,
      requested: agentCopy ? { agentCopy } : undefined,
      terminal: undefined
    })
  expect(names()).toEqual(['--context'])
  expect(names('copilot.work')).toEqual(['--secret-env-vars'])
})
