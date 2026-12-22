import type { Translate } from '@/i18n/use-translate'
import {
  isOlderComputer,
  type HealthMachine,
  type HealthReading,
  type HealthRow
} from './quibo-factory-health'
import { formatComputerName } from './QuiboTopBar'

export type HealthProblem = {
  key: string
  title: string
  /** What to do about it. */
  advice: string
}

/** Below this, a computer is close to the 2 GB at which an engine stops taking tickets. */
export const LOW_DISK_GB = 10
export const LOW_MEMORY_PERCENT = 5

function blockedAdvice(reason: string, t: Translate): string {
  if (reason === 'low disk space') {
    return t(
      'quibo.shell.factoryHealth.adviceDisk',
      'Free up disk space on it. It takes tickets again by itself.'
    )
  }
  if (reason === 'low memory') {
    return t(
      'quibo.shell.factoryHealth.adviceMemory',
      'Close apps or stop agents on it. It takes tickets again by itself.'
    )
  }
  if (reason.startsWith('subscription usage limit')) {
    return t(
      'quibo.shell.factoryHealth.adviceUsageLimit',
      'It takes tickets again by itself after that time. To go on sooner, use another account.'
    )
  }
  return t(
    'quibo.shell.factoryHealth.adviceBlocked',
    'It takes no new tickets until that is solved on the computer.'
  )
}

export function readingProblems(
  reading: HealthReading,
  orgName: string,
  t: Translate
): HealthProblem[] {
  const { computer, health, healthChecking, snapshot } = reading
  const name = formatComputerName(reading.name)
  const key = (kind: string): string => `${kind}:${computer.id}`
  if (reading.state === 'loading') {
    return []
  }
  if (computer.connection !== 'connected') {
    return [
      {
        key: key('unreachable'),
        title: t('quibo.shell.couldNotReach', 'Could not reach {{computer}}', { computer: name }),
        advice: t(
          'quibo.shell.factoryHealth.adviceUnreachable',
          'Check that it is on, connected and running Quibo. Its state is not known until then.'
        )
      }
    ]
  }
  const problems: HealthProblem[] = []
  if (reading.state === 'offline' && !snapshot && !reading.error) {
    problems.push({
      key: key('silent'),
      title: t(
        'quibo.shell.factoryHealth.noAnswer',
        '{{computer}} did not say which organisations it runs',
        { computer: name }
      ),
      advice: t(
        'quibo.shell.factoryHealth.adviceNoAnswer',
        'It may run {{organisation}}. Press Refresh. If it stays, restart Quibo on that computer.',
        { organisation: orgName }
      )
    })
  } else if (reading.state === 'offline') {
    problems.push({
      key: key('engine'),
      title: t('quibo.shell.factory.engineOffline', 'Engine offline on {{computer}}', {
        computer: name
      }),
      advice: [
        reading.error,
        t(
          'quibo.shell.factoryHealth.adviceEngine',
          'Check the {{organisation}} engine on that computer. Its tickets are not known until it answers.',
          { organisation: orgName }
        )
      ]
        .filter(Boolean)
        .join(' ')
    })
  } else if (isOlderComputer(reading)) {
    problems.push({
      key: key('older'),
      title: t('quibo.shell.costs.computerNeedsUpdate', '{{computer}} needs a newer version', {
        computer: name
      }),
      advice: t(
        'quibo.shell.factoryHealth.adviceOlderComputer',
        'Quibo on that computer cannot report agent slots, blocked computers and repeated failures yet. Update it to see them.'
      )
    })
  } else if (snapshot?.unread?.length || snapshot?.machines.length === 0) {
    problems.push({
      key: key('unread'),
      title: t(
        'quibo.shell.factoryHealth.unread',
        'Part of the {{organisation}} engine’s data on {{computer}} is missing',
        { organisation: orgName, computer: name }
      ),
      advice: t(
        'quibo.shell.factoryHealth.adviceUnread',
        'Press Refresh. If it stays, check the engine’s log on that computer.'
      )
    })
  }
  if (!health) {
    if (!healthChecking) {
      problems.push({
        key: key('no-health'),
        title: t('quibo.shell.factoryHealth.noReadings', 'No readings from {{computer}}', {
          computer: name
        }),
        advice: t(
          'quibo.shell.factoryHealth.adviceNoReadings',
          'Its memory, disk and load are not known. Press Refresh. If it stays, update Quibo on that computer.'
        )
      })
    }
    return problems
  }
  if (health.diskFreeGb !== undefined && health.diskFreeGb < LOW_DISK_GB) {
    problems.push({
      key: key('disk'),
      title: t('quibo.shell.factoryHealth.lowDisk', '{{computer}} has {{free}} GB of disk left', {
        computer: name,
        free: health.diskFreeGb
      }),
      advice: t(
        'quibo.shell.factoryHealth.adviceLowDisk',
        'Free up disk space on it. By default an engine takes no tickets below 2 GB.'
      )
    })
  }
  if (health.memoryFreePercent <= LOW_MEMORY_PERCENT) {
    problems.push({
      key: key('memory'),
      title: t(
        'quibo.shell.factoryHealth.lowMemory',
        '{{computer}} has {{percent}}% of memory left',
        { computer: name, percent: health.memoryFreePercent }
      ),
      advice: t(
        'quibo.shell.factoryHealth.adviceLowMemory',
        'Close apps or stop agents on it before more tickets start.'
      )
    })
  }
  return problems
}

export function machineProblem(
  machine: HealthMachine,
  row: HealthRow,
  t: Translate
): HealthProblem | null {
  const computer = formatComputerName(row.name)
  if (!machine.runAgents) {
    return null
  }
  if (!machine.online) {
    // A lost connection or an engine that is down is already listed for that computer.
    return row.reading && row.reading.state !== 'ready'
      ? null
      : {
          key: `silent:${machine.id}`,
          title: t(
            'quibo.shell.factoryHealth.machineOffline',
            '{{computer}} stopped reporting to the engine',
            { computer }
          ),
          advice: t(
            'quibo.shell.factoryHealth.adviceMachineOffline',
            'It takes no tickets. Check that it is on and that its engine is running.'
          )
        }
  }
  return machine.blockedReason
    ? {
        key: `blocked:${machine.id}`,
        title: t(
          'quibo.shell.factoryHealth.machineBlocked',
          '{{computer}} takes no new tickets: {{reason}}',
          { computer, reason: machine.blockedReason }
        ),
        advice: blockedAdvice(machine.blockedReason, t)
      }
    : null
}
