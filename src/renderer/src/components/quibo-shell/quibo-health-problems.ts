import type { Translate } from '@/i18n/use-translate'
import type {
  QuiboEngineTicket,
  QuiboRepeatedFailure
} from '../../../../shared/quibo/control-room-types'
import {
  agentSlots,
  isOlderComputer,
  type HealthReading,
  type HealthRow,
  type WaitCause,
  type WaitingTicket
} from './quibo-factory-health'
import {
  machineProblem,
  readingProblems,
  type HealthProblem
} from './quibo-health-computer-problems'
import { formatComputerName } from './QuiboTopBar'
import type { FailureReports } from './use-quibo-repeated-failures'

const ROOM_REASONS = new Map<string | null | undefined, string>([
  ['low disk space', 'disk'],
  ['low memory', 'memory']
])
const STUCK_MS = 5 * 60_000

// The computers' own problems explain the other causes, and the queue shows each reason.
const QUEUE_PROBLEMS = [
  'slot',
  'budget',
  'approval',
  'other'
] as const satisfies readonly WaitCause[]

function queueProblem(
  cause: (typeof QUEUE_PROBLEMS)[number],
  count: number,
  rows: readonly HealthRow[],
  t: Translate
): HealthProblem {
  switch (cause) {
    case 'slot': {
      const slots = agentSlots(rows)
      return {
        key: 'queue:slot',
        title: t(
          'quibo.shell.factoryHealth.slotsFull',
          'All {{total}} agent slots are in use and {{count}} tickets wait for one',
          {
            count,
            total: slots?.total ?? 0,
            defaultValue_one:
              'All {{total}} agent slots are in use and {{count}} ticket waits for one'
          }
        ),
        advice: t(
          'quibo.shell.factoryHealth.adviceSlots',
          'They start as runs end. To run more at once, raise the engine’s maxConcurrent or turn on Run agents on another computer.'
        )
      }
    }
    case 'budget':
      return {
        key: 'queue:budget',
        title: t('quibo.shell.factoryHealth.budgetWait', '{{count}} tickets wait for budget', {
          count,
          defaultValue_one: '{{count}} ticket waits for budget'
        }),
        advice: t(
          'quibo.shell.factoryHealth.adviceBudget',
          'The queue below names the budget. Raise it with “quibo-engine budget set”.'
        )
      }
    case 'approval':
      return {
        key: 'queue:approval',
        title: t(
          'quibo.shell.factoryHealth.approvalWait',
          '{{count}} tickets wait for an approval',
          { count, defaultValue_one: '{{count}} ticket waits for an approval' }
        ),
        advice: t('quibo.shell.factoryHealth.adviceApproval', 'Decide in Needs you.')
      }
    case 'other':
      return {
        key: 'queue:other',
        title: t('quibo.shell.factoryHealth.heldWait', 'The engine holds {{count}} tickets', {
          count,
          defaultValue_one: 'The engine holds {{count}} ticket'
        }),
        advice: t(
          'quibo.shell.factoryHealth.adviceHeld',
          'Solve the reason shown for each ticket in the queue below.'
        )
      }
  }
}

/** Everything known to be wrong or missing, each with what to do. */
export function healthProblems({
  readings,
  rows,
  machinesKnown,
  waiting,
  failures,
  reports,
  tickets,
  orgName,
  t
}: {
  readings: readonly HealthReading[]
  rows: readonly HealthRow[]
  machinesKnown: boolean
  waiting: readonly WaitingTicket<QuiboEngineTicket>[]
  failures: readonly QuiboRepeatedFailure[]
  reports: FailureReports
  tickets: readonly QuiboEngineTicket[]
  orgName: string
  t: Translate
}): HealthProblem[] {
  // Why: an engine blocked by low disk or memory already lists it, with what it stops.
  const listed = new Set(
    rows.flatMap(({ reading, machine }) => {
      const kind = machine?.online && machine.runAgents && ROOM_REASONS.get(machine.blockedReason)
      return reading && kind ? [`${kind}:${reading.computer.id}`] : []
    })
  )
  const problems = readings
    .flatMap((reading) => readingProblems(reading, orgName, t))
    .filter(({ key }) => !listed.has(key))
  if (machinesKnown && !rows.some(({ machine }) => machine?.runAgents)) {
    problems.push({
      key: 'no-runner',
      title: t(
        'quibo.shell.factoryHealth.noRunner',
        'No computer runs agents for {{organisation}}',
        { organisation: orgName }
      ),
      advice: t(
        'quibo.shell.factoryHealth.adviceNoRunner',
        'No ticket starts until one does. Turn it on with “quibo-engine run-agents on” and the computer’s name.'
      )
    })
  }
  for (const row of rows) {
    const problem = row.machine && machineProblem(row.machine, row, t)
    if (problem) {
      problems.push(problem)
    }
  }
  for (const cause of QUEUE_PROBLEMS) {
    const count = waiting.filter((entry) => entry.cause === cause).length
    if (count > 0) {
      problems.push(queueProblem(cause, count, rows, t))
    }
  }
  // An engine with a free slot starts a ticket within seconds.
  const stuckSince = Date.now() - STUCK_MS
  const stuck = waiting.filter(
    ({ cause, ticket }) => cause === null && Date.parse(ticket.updatedAt) < stuckSince
  ).length
  if (stuck > 0 && machinesKnown && agentSlots(rows)) {
    problems.push({
      key: 'queue:stuck',
      title: t(
        'quibo.shell.factoryHealth.stuck',
        '{{count}} tickets wait although a slot is free',
        { count: stuck, defaultValue_one: '{{count}} ticket waits although a slot is free' }
      ),
      advice: t(
        'quibo.shell.factoryHealth.adviceStuck',
        'The engine gives no reason. Check its log on the computer that runs agents.'
      )
    })
  }
  const needOwner = tickets.filter(({ status }) => status === 'needs-owner').length
  if (needOwner > 0) {
    problems.push({
      key: 'needs-owner',
      title: t('quibo.shell.factoryHealth.needsOwner', '{{count}} tickets stopped for a person', {
        count: needOwner,
        defaultValue_one: '{{count}} ticket stopped for a person'
      }),
      advice: t('quibo.shell.factoryHealth.adviceNeedsOwner', 'Read why in Needs you and answer.')
    })
  }
  const ended = new Set(
    tickets.filter(({ status }) => status === 'done' || status === 'cancelled').map(({ id }) => id)
  )
  const failing = failures.filter(({ ticketId }) => !ended.has(ticketId)).length
  if (failing > 0) {
    problems.push({
      key: 'failing',
      title: t('quibo.shell.factoryHealth.keepFailing', '{{count}} tickets keep failing', {
        count: failing,
        defaultValue_one: '{{count}} ticket keeps failing'
      }),
      advice: t(
        'quibo.shell.factoryHealth.adviceFailing',
        'Read the last error below and solve its cause before the ticket runs again.'
      )
    })
  }
  for (const reading of readings) {
    const report = reports[reading.computer.id]
    const computer = formatComputerName(reading.name)
    if (report?.status === 'needs-update' && !isOlderComputer(reading)) {
      problems.push({
        key: `failures-older:${reading.computer.id}`,
        title:
          report.part === 'engine'
            ? t('quibo.shell.costs.engineNeedsUpdate', 'The engine needs a newer version')
            : t('quibo.shell.costs.computerNeedsUpdate', '{{computer}} needs a newer version', {
                computer
              }),
        advice:
          report.part === 'engine'
            ? t(
                'quibo.shell.factoryHealth.adviceOlderEngine',
                'The {{organisation}} engine used by {{computer}} cannot report repeated failures yet. Update it to see them.',
                { organisation: orgName, computer }
              )
            : t(
                'quibo.shell.factoryHealth.adviceOlderFailures',
                'Quibo on that computer cannot report repeated failures yet. Update it to see them.'
              )
      })
    } else if (report?.status === 'unavailable') {
      problems.push({
        key: `failures-unread:${reading.computer.id}`,
        title: t(
          'quibo.shell.factoryHealth.failuresUnread',
          'Could not read repeated failures from {{computer}}',
          { computer }
        ),
        advice:
          report.error || t('quibo.shell.costs.unavailableHint', 'Press Refresh to try again.')
      })
    }
  }
  return problems
}
