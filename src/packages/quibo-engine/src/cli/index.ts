import { parseArgs } from 'node:util'
import { EngineError } from '../contracts'
import { attachCommands } from './attach-command'
import { budgetCommands } from './budget-commands'
import { goalCommands } from './goal-commands'
import type { Command } from './command'
import { machineCommands } from './machine-commands'
import { memberCommands } from './member-commands'
import { printable } from './output'
import { setupCommands } from './setup-commands'
import { statusCommands } from './status-commands'
import { syncExternalCommands } from './sync-external-command'
import { ticketCommands } from './ticket-commands'

const COMMANDS: Command[] = [
  ...setupCommands,
  ...statusCommands,
  ...ticketCommands,
  ...syncExternalCommands,
  ...machineCommands,
  ...memberCommands,
  ...budgetCommands,
  ...goalCommands,
  ...attachCommands
]

const HELP = [
  'quibo-engine <command>',
  ...COMMANDS.map(({ usage, options = {} }) => {
    const flags = Object.entries(options).map(
      ([name, option]) => `[--${name}${option.type === 'string' ? ' <value>' : ''}]`
    )
    return `  ${[usage, ...flags].join(' ')}`
  }),
  'create only creates: the ticket waits for Launch, unless Auto-start is on in the organisation. Start it with launch <ticket>, or create it with --launch to do both.',
  'launch --reopen --reason <text> reopens a done, cancelled or needs-owner ticket first. launch waits up to 30s for an earlier run to let go of the ticket.',
  'sync-external brings in tickets kept in Notion and herdr, which it only reads (docs/quibo/EXTERNAL-TICKETS.md). Start with --dry-run.',
  'attach watches one agent terminal of the Quibo app on this computer and types into it. With several agents it lists them and stops: name one with --terminal.',
  'First setup: `quibo-engine-service run` creates the owner and token (docs/quibo/ENGINE-SETUP.md).',
  'Connection: QUIBO_ENGINE_URL with QUIBO_ENGINE_TOKEN or QUIBO_ENGINE_TOKEN_FILE.',
  'init is only for a database with no owner yet: it needs QUIBO_ENGINE_DSN, --owner and --computer.'
].join('\n')

/** Words people try that are named differently here. */
const SAME_AS: Record<string, string> = {
  run: 'launch <ticket>',
  task: 'create <title>',
  ticket: 'create <title>, launch <ticket>, or list',
  org: 'init, or members',
  project: 'project list, or project add <name>'
}

function helpFor(argv: string[]): number {
  const [word] = argv
  const asked = !word || word === 'help' || argv.includes('--help') || argv.includes('-h')
  console.log(printable(HELP))
  if (asked) {
    return 0
  }
  const hint = Object.hasOwn(SAME_AS, word) ? `. Try: ${SAME_AS[word]}` : ''
  console.error(printable(`Unknown command: ${word}${hint}`))
  return 2
}

async function dispatch(argv: string[]): Promise<number> {
  const end = argv.indexOf('--')
  const flags = end === -1 ? argv : argv.slice(0, end)
  if (flags.includes('--help') || flags.includes('-h')) {
    return helpFor(flags)
  }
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
  return helpFor(argv)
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
