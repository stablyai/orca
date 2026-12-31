import { expect, it } from 'vitest'
import { CLI_COMMAND_NAMES } from '../../main/startup/cli-launch/cli-command-names'
import { specPaths } from '../discovery/command-spec'
import { COMMAND_SPECS } from '../specs'
import { HANDLER_GROUPS } from './handler-group-manifest'

const sorted = (names: Iterable<string>): string[] => [...new Set(names)].sort()

it('lists the first word of every command, so the packaged Linux app hands it to the CLI', () => {
  const firstWords = COMMAND_SPECS.flatMap((spec) => specPaths(spec).map((path) => path[0]!))
  // Agent Teams calls this one itself, so it has no spec.
  expect(sorted(CLI_COMMAND_NAMES)).toEqual(sorted([...firstWords, 'agent-teams-tmux']))
})

it('has a handler for every command', async () => {
  const handlers = await Promise.all(HANDLER_GROUPS.map((group) => group.load()))
  const handled = new Set(
    HANDLER_GROUPS.flatMap((group, index) => group.keys.filter((key) => handlers[index]![key]))
  )
  const commands = COMMAND_SPECS.map((spec) => spec.path.join(' '))
  expect(commands.filter((command) => !handled.has(command))).toEqual([])
})
