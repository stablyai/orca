import { EngineError, type MirroredTicket, type MirrorOutcome } from '../contracts'
import { collectTickets } from '../external/collect'
import { readExternalConfig } from '../external/config'
import { parseDay, withoutOldFinished, type Chosen } from '../external/finished-since'
import { createNotionReader } from '../external/notion-cards'
import { text, type Command } from './command'
import { connectFromEnvironment } from './engine-connection'
import { print, printable } from './output'

const note = (line: string): void => console.error(printable(line))

const ownerOf = ({ heldBy }: MirroredTicket): string => heldBy ?? 'quibo'

function countBy(values: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([value, count]) => `  ${String(count).padStart(4)}  ${value}`)
    .join('\n')
}

function reportSkipped({ skipped: { old, undated }, byLastEdit }: Chosen, since: string): void {
  note(`skipped: ${old + undated} finished tickets that are not in the engine yet`)
  note(
    countBy([
      ...Array<string>(old).fill(`finished before ${since}`),
      ...Array<string>(undated).fill('no Notion card with a date')
    ])
  )
  if (byLastEdit > 0) {
    note(`${byLastEdit} finished cards have no completed date, so their last edit was used`)
  }
}

function report(tickets: MirroredTicket[], outcomes: MirrorOutcome[], unread: string[]): void {
  note(`${tickets.length} tickets\nowner, phase:`)
  note(countBy(tickets.map((ticket) => `${ownerOf(ticket)}, ${ticket.phase}`)))
  note(`Notion status:\n${countBy(tickets.map(({ status }) => status ?? 'unknown'))}`)
  note(`action:\n${countBy(outcomes.map(({ action }) => action))}`)
  if (unread.length > 0) {
    note(`GitHub did not answer for these, shown as last recorded: ${unread.join(', ')}`)
  }
  const list = tickets.map((ticket, index) => ({
    key: ticket.key,
    title: ticket.title,
    owner: ownerOf(ticket),
    phase: ticket.phase,
    notionStatus: ticket.status,
    workflow: ticket.workflowName,
    pullRequests: ticket.pullRequests.map(
      ({ repo, number, state, ci }) =>
        `${repo}#${number} ${state ?? 'unknown'}, CI ${ci ?? 'unknown'}`
    ),
    action: outcomes[index].action,
    ticket: outcomes[index].number,
    note: outcomes[index].note
  }))
  print(JSON.stringify(list, null, 2))
}

export const syncExternalCommands: Command[] = [
  {
    usage: 'sync-external',
    options: {
      config: { type: 'string' },
      'finished-since': { type: 'string' },
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' }
    },
    async run(_args, flags) {
      const file = text(flags, 'config')
      if (!file || Boolean(flags['dry-run']) === Boolean(flags.apply)) {
        throw new EngineError('invalid', 'Pass --config <file> and either --dry-run or --apply')
      }
      const day = text(flags, 'finished-since')
      const since = day === undefined ? null : parseDay(day)
      const config = await readExternalConfig(file)
      const token = process.env[config.notion.tokenEnv]?.trim()
      if (!token) {
        throw new EngineError('invalid', `Set ${config.notion.tokenEnv} to a Notion token`)
      }
      const engine = connectFromEnvironment()
      const [projects, known] = await Promise.all([
        engine.call('members', 'projects'),
        engine.call('tickets', 'list')
      ])
      const keys = known.flatMap(({ externalKey }) => externalKey ?? [])
      const notion = createNotionReader(config.notion, token)
      const found = await collectTickets(config, { projects, keys }, notion)
      const chosen = since
        ? await withoutOldFinished(found.tickets, found.cards, since, (old) =>
            engine.call('tickets', 'mirror', { tickets: old, dryRun: true })
          )
        : null
      const tickets = chosen?.tickets ?? found.tickets
      const outcomes = await engine.call('tickets', 'mirror', { tickets, dryRun: !flags.apply })
      report(tickets, outcomes, found.unread)
      if (chosen && since) {
        reportSkipped(chosen, since)
      }
      if (!flags.apply) {
        note('Dry run: nothing was written.')
      }
      return outcomes.some(({ action }) => action === 'conflict') ? 1 : 0
    }
  }
]
