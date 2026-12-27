import { describe, expect, it } from 'vitest'
import { effectiveAllowedFlags } from '../arguments/args'
import { formatCommandHelp } from '../discovery/help'
import { COMMAND_SPECS } from './index'

const PAGE_COMMANDS = [
  'browser tab profile set',
  'browser tab profile show',
  'browser tab profile use-default',
  'browser tab profile clone'
]

function specFor(command: string) {
  const spec = COMMAND_SPECS.find((candidate) => candidate.path.join(' ') === command)
  if (!spec) throw new Error(`Missing command spec: ${command}`)
  return spec
}

function optionFlags(command: string): string[] {
  const help = formatCommandHelp(specFor(command))
  const marker = '\nOptions:\n'
  const start = help.indexOf(marker)
  if (start < 0) return []
  const rest = help.slice(start + marker.length)
  const end = rest.indexOf('\n\n')
  return (end < 0 ? rest : rest.slice(0, end))
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0])
}

describe('browser tab profile help', () => {
  it.each(PAGE_COMMANDS)('lists --page once for %s', (command) => {
    expect(optionFlags(command).filter((flag) => flag === '--page')).toEqual(['--page'])
  })

  it.each(PAGE_COMMANDS)('still accepts --page for %s', (command) => {
    expect(effectiveAllowedFlags(specFor(command))).toContain('page')
  })
})
