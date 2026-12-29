import { expect, it } from 'vitest'
import { savedArgumentNames } from './worker-saved-arguments'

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
