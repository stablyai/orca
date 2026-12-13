import { expect, it } from 'vitest'
import { readCommandFlag } from './automation-command-flag'
import { DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS } from '../../shared/automations/launch/automation-precheck'

it('uses the timeout default only when omitted', () => {
  const flags = new Map([['command', 'echo ok']])
  expect(readCommandFlag(flags)?.timeoutSeconds).toBe(DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS)
  flags.set('command-timeout', '')
  expect(() => readCommandFlag(flags)).toThrow('--command-timeout')
  flags.set('command-timeout', '15')
  expect(readCommandFlag(flags)?.timeoutSeconds).toBe(15)
})
