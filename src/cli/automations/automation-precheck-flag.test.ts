import { describe, expect, it } from 'vitest'
import { COMMAND_SPECS } from '../specs/index'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import { getPrecheckFlag, readPrecheckFlags, resolvePrecheck } from './automation-precheck-flag'

function parseFlags(argv: string[]) {
  const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
  const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  return parsed.flags
}

describe('automation precheck timeout flags', () => {
  it('rejects an empty --precheck-timeout instead of treating it as omitted', () => {
    const createFlags = parseFlags([
      'automations',
      'create',
      '--name',
      'test',
      '--trigger',
      'daily',
      '--prompt',
      'test',
      '--precheck',
      'true',
      '--precheck-timeout',
      ''
    ])
    expect(() => getPrecheckFlag(createFlags)).toThrow(
      /Invalid numeric value for --precheck-timeout/
    )

    const editFlags = parseFlags([
      'automations',
      'edit',
      'a',
      '--precheck',
      'new',
      '--precheck-timeout',
      ''
    ])
    expect(() =>
      resolvePrecheck(readPrecheckFlags(editFlags), { command: 'old', timeoutSeconds: 90 })
    ).toThrow(/Invalid numeric value for --precheck-timeout/)

    const timeoutOnly = parseFlags(['automations', 'edit', 'a', '--precheck-timeout', ''])
    expect(() => readPrecheckFlags(timeoutOnly)).toThrow(
      /Invalid numeric value for --precheck-timeout/
    )

    const equalsForm = parseFlags(['automations', 'edit', 'a', '--precheck-timeout='])
    expect(equalsForm.get('precheck-timeout')).toBe('')
    expect(() => readPrecheckFlags(equalsForm)).toThrow(
      /Invalid numeric value for --precheck-timeout/
    )
  })

  it('keeps omitted and whitespace timeout behavior', () => {
    const omitted = parseFlags([
      'automations',
      'create',
      '--name',
      'test',
      '--trigger',
      'daily',
      '--prompt',
      'test',
      '--precheck',
      'true'
    ])
    expect(getPrecheckFlag(omitted)).toEqual({ command: 'true', timeoutSeconds: 60 })

    const spaced = parseFlags([
      'automations',
      'create',
      '--name',
      'test',
      '--trigger',
      'daily',
      '--prompt',
      'test',
      '--precheck',
      'true',
      '--precheck-timeout',
      ' '
    ])
    expect(() => getPrecheckFlag(spaced)).toThrow(/Invalid numeric value for --precheck-timeout/)
  })
})
