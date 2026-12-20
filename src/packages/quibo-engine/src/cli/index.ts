import { parseArgs } from 'node:util'
import { EngineError } from '../contracts'
import { budgetCommands } from './budget-commands'
import type { Command } from './command'
import { machineCommands } from './machine-commands'
import { memberCommands } from './member-commands'
import { printable } from './output'
import { setupCommands } from './setup-commands'
import { ticketCommands } from './ticket-commands'

const COMMANDS: Command[] = [
  ...setupCommands,
  ...ticketCommands,
  ...machineCommands,
  ...memberCommands,
  ...budgetCommands
]

const HELP = [
  'quibo-engine <command>',
  ...COMMANDS.map(({ usage, options = {} }) => {
    const flags = Object.entries(options).map(
      ([name, option]) => `[--${name}${option.type === 'string' ? ' <value>' : ''}]`
    )
    return `  ${[usage, ...flags].join(' ')}`
  }),
  'Connection: QUIBO_ENGINE_URL with QUIBO_ENGINE_TOKEN or QUIBO_ENGINE_TOKEN_FILE.',
  'init uses QUIBO_ENGINE_DSN.'
].join('\n')

async function dispatch(argv: string[]): Promise<number> {
  for (const command of COMMANDS) {
    const parts = command.usage.split(' ')
    const words = parts.filter((part) => !part.startsWith('<'))
    if (!words.every((word, index) => argv[index] === word)) {
      continue
    }
    const { positionals, values } = parseArgs({
      args: argv.slice(words.length),
      options: command.options ?? {},
      allowPositionals: true
    })
    if (positionals.length !== parts.length - words.length) {
      throw new EngineError('invalid', `Usage: ${command.usage}`)
    }
    return (await command.run(positionals, values)) ?? 0
  }
  const asked = argv.length === 0 || ['help', '--help', '-h'].includes(argv[0])
  console.log(printable(HELP))
  return asked ? 0 : 2
}

/** Resolves to the process exit code. */
export async function runCli(argv: string[]): Promise<number> {
  try {
    return await dispatch(argv)
  } catch (error) {
    const code = error instanceof EngineError ? `${error.code}: ` : ''
    console.error(printable(`${code}${error instanceof Error ? error.message : String(error)}`))
    return 1
  }
}
