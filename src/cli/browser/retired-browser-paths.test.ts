import { describe, expect, it } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { buildAgentContext } from '../discovery/agent-context'
import { specPaths } from '../discovery/command-spec'
import { suggestCommands } from '../discovery/command-suggestion'
import { formatGroupHelp } from '../discovery/help'
import { COMMAND_SPECS } from '../specs'

const COMMAND_PATHS = COMMAND_SPECS.flatMap(specPaths)
const parse = (argv: string[]) =>
  normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS))

describe('root browser commands moved under `orca browser`', () => {
  it.each([
    ['click', '--element', '@e3', '--page', 'p1'],
    ['tab', 'profile', 'set-default', '--profile', 'work'],
    ['cookie', 'import', '--from', 'chrome', '--domain', 'a.com', '--domain', 'b.com'],
    ['extension', 'reload', 'abc'],
    ['--json', 'storage', 'local', 'get', '--key', 'k']
  ])('still runs the root form of %s %s', (...argv) => {
    const at = argv.findIndex((token) => !token.startsWith('--'))
    const moved = parse([...argv.slice(0, at), 'browser', ...argv.slice(at)])
    expect(moved.commandPath[0]).toBe('browser')
    expect(parse(argv)).toEqual(moved)
  })

  it('keeps `tab move` apart from the browser tab commands', () => {
    expect(parse(['tab', 'move', '--tab', 't1', '--back']).commandPath).toEqual(['tab', 'move'])
  })

  it('advertises only the new form', () => {
    const { commands } = buildAgentContext(COMMAND_SPECS)
    const click = commands.find((command) => command.command === 'browser click')
    expect(click?.aliases).toEqual([])
    expect(commands.some((command) => command.command === 'click')).toBe(false)
    expect(suggestCommands(COMMAND_SPECS, ['clik'])[0]).toBe('browser click')
    expect(formatGroupHelp(COMMAND_SPECS, ['mouse'])).toBe(
      formatGroupHelp(COMMAND_SPECS, ['browser', 'mouse'])
    )
    expect(formatGroupHelp(COMMAND_SPECS, ['tab'])).toContain('orca browser tab --help')
  })
})
