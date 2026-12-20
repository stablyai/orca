import type { Command } from './command'
import { connectFromEnvironment } from './engine-connection'
import { print } from './output'

export const goalCommands: Command[] = [
  {
    usage: 'goals',
    async run() {
      const engine = connectFromEnvironment()
      const [goals, tickets] = await Promise.all([
        engine.call('goals', 'list'),
        engine.call('tickets', 'list')
      ])
      const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]))
      for (const goal of goals) {
        print(
          goal.closedAt ? 'closed' : goal.offTrack ? 'open, off track' : 'open',
          goal.title,
          `${goal.metric} ${goal.current}/${goal.target}`,
          `done ${goal.progress.done}/${goal.progress.total}`,
          `spent ${goal.spent}/${goal.budget}`,
          `due ${goal.deadline}`,
          goal.id
        )
        for (const milestone of goal.milestones) {
          const { done, total } = milestone.progress
          print('  milestone', milestone.title, `done ${done}/${total}`, milestone.id)
          for (const ticketId of milestone.ticketIds) {
            const ticket = byId.get(ticketId)
            print(
              '   ',
              ...(ticket ? [`#${ticket.number}`, ticket.status, ticket.title] : [ticketId])
            )
          }
        }
      }
    }
  }
]
