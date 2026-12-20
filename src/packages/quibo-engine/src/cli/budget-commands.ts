import { EngineError, type Budget, type BudgetScope } from '../contracts'
import { text, type Command, type Flags } from './command'
import { connectFromEnvironment, type EngineConnection } from './engine-connection'
import { findMachine, findProject, findTicket } from './lookup'
import { print } from './output'

function show({ scope, limit, spent, tiers }: Budget): void {
  print(
    scope.kind,
    scope.id ?? '-',
    `limit ${limit}`,
    `spent ${spent}`,
    `tiers ${tiers.join(',') || '-'}`
  )
}

function amounts(flags: Flags): { limit: number; tiers: number[] } {
  const limit = text(flags, 'limit')
  if (!limit?.trim()) {
    throw new EngineError('invalid', 'Pass --limit <amount>')
  }
  const tiers = text(flags, 'tiers')
  const wanted = { limit: Number(limit), tiers: tiers ? tiers.split(',').map(Number) : [] }
  if (![wanted.limit, ...wanted.tiers].every(Number.isFinite)) {
    throw new EngineError('invalid', '--limit and --tiers take numbers, such as 10 and 5,8')
  }
  return wanted
}

function setCommand(
  usage: string,
  scopeOf: (engine: EngineConnection, ref: string) => Promise<BudgetScope>
): Command {
  return {
    usage,
    options: { limit: { type: 'string' }, tiers: { type: 'string' } },
    async run([ref], flags) {
      const wanted = amounts(flags)
      const engine = connectFromEnvironment()
      const scope = await scopeOf(engine, ref)
      show(await engine.call('budget', 'set', { scope, ...wanted }))
    }
  }
}

export const budgetCommands: Command[] = [
  {
    usage: 'budgets',
    async run() {
      for (const budget of await connectFromEnvironment().call('budget', 'list')) {
        show(budget)
      }
    }
  },
  setCommand('budget set global', async () => ({ kind: 'global', id: null })),
  setCommand('budget set project <project>', async (engine, ref) => ({
    kind: 'project',
    id: (await findProject(engine, ref)).id
  })),
  setCommand('budget set machine <machine>', async (engine, ref) => ({
    kind: 'machine',
    id: (await findMachine(engine, ref)).id
  })),
  setCommand('budget set ticket <ticket>', async (engine, ref) => ({
    kind: 'ticket',
    id: (await findTicket(engine, ref)).id
  }))
]
