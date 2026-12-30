import type { Translate } from '@/i18n/use-translate'
import type { WorkerDockEntry } from '../../../../../../../shared/orchestration/dock/worker-dock'
import { sliceAtCodeUnitLimit } from '../../../../../../../shared/text/surrogate-safe-text-slice'

export function workerDockStateLabel(t: Translate, state: WorkerDockEntry['state']): string {
  switch (state) {
    case 'waiting':
    case 'coordinator':
      return t('components.native-chat.workerDock.coordinator', 'Waiting on coordinator')
    case 'starting':
      return t('components.native-chat.workerDock.starting', 'Starting')
    case 'running':
      return t('components.native-chat.workerDock.running', 'Running')
    case 'idle':
      return t('components.native-chat.workerDock.idle', 'Idle')
    case 'saving':
      return t('components.native-chat.workerDock.saving', 'Saving result…')
    case 'failed':
      return t('components.native-chat.workerDock.failed', 'Failed')
    case 'unexpected':
      return t('components.native-chat.workerDock.unexpected', 'Stopped unexpectedly')
    case 'stopping':
      return t('components.native-chat.workerDock.stopping', 'Stopping…')
    case 'unavailable':
      return t('components.native-chat.workerDock.unavailableState', 'Status unavailable')
    case 'needs-you':
      return t('components.native-chat.workerDock.needsYou', 'Waiting on you')
  }
}
export function workerDockKindLabel(t: Translate, kind: string): string {
  switch (kind) {
    case 'worker':
      return t('components.native-chat.workerDock.worker', 'Worker')
    case 'command':
      return t('components.native-chat.workerDock.command', 'Command')
    case 'workflow':
      return t('components.native-chat.workerDock.workflow', 'Workflow')
    case 'monitor':
      return t('components.native-chat.workerDock.monitor', 'Monitor')
    case 'agent':
      return t('components.native-chat.workerDock.agent', 'Subagent')
    default:
      return t('components.native-chat.workerDock.task', 'Task')
  }
}
/** Provider subagents carry kind 'agent' and are counted apart from orchestration workers. */
export function workerDockIsSubagentKind(kind: string | undefined): boolean {
  return kind === 'agent'
}

/** Agents sit in the top group: orchestration workers (whose identities carry no kind) and subagents.
 *  Commands, monitors, workflows (whose agents are listed inside the run) and unclassified tasks are
 *  background work, listed in their own group. */
export function workerDockIsAgentKind(kind: string | undefined): boolean {
  return kind === undefined || kind === 'worker' || kind === 'agent'
}

/** "1 worker", "3 workers": orchestration workers only. */
export function workerDockWorkerCount(t: Translate, count: number): string {
  return t('components.native-chat.workerDock.workerCount', '{{count}} workers', {
    count,
    defaultValue_one: '{{count}} worker'
  })
}

/** "1 subagent", "3 subagents": provider subagents only. */
export function workerDockSubagentCount(t: Translate, count: number): string {
  return t('components.native-chat.workerDock.subagentCount', '{{count}} subagents', {
    count,
    defaultValue_one: '{{count}} subagent'
  })
}

/** "1 background command": the chip when only commands are listed, and the spoken count. */
export function workerDockBackgroundCommandCount(t: Translate, count: number): string {
  return t(
    'components.native-chat.workerDock.backgroundCommandCount',
    '{{count}} background commands',
    {
      count,
      defaultValue_one: '{{count}} background command'
    }
  )
}

/** "1 command running": the main agent's own commands when no agent is counted beside them. */
export function workerDockRunningCommandCount(t: Translate, count: number): string {
  return t('components.native-chat.workerDock.runningCommandCount', '{{count}} commands running', {
    count,
    defaultValue_one: '{{count}} command running'
  })
}

/** "1 command": beside a worker or subagent count, which already says what the tray holds. */
export function workerDockCommandCount(t: Translate, count: number): string {
  return t('components.native-chat.workerDock.commandCount', '{{count}} commands', {
    count,
    defaultValue_one: '{{count}} command'
  })
}

/** "1 workflow", "2 workflows": counted apart from commands in the chip and its spoken form. */
export function workerDockWorkflowCount(t: Translate, count: number): string {
  return t('components.native-chat.workerDock.workflowCount', '{{count}} workflows', {
    count,
    defaultValue_one: '{{count}} workflow'
  })
}

/** "4/6 agents": done of dispatched, across every open workflow. */
export function workerDockWorkflowAgentCount(t: Translate, done: number, total: number): string {
  return t('components.native-chat.workerDock.workflowAgentCount', '{{done}}/{{total}} agents', {
    done,
    total
  })
}

/** "5 done": agents that finished, however they were started. */
export function workerDockDoneCount(t: Translate, count: number): string {
  return t('components.native-chat.workerDock.doneCount', '{{count}} done', { count })
}

/** Both counts as one message, so a language can order and join them its own way. */
export function workerDockMixedCount(
  t: Translate,
  workers: string,
  commands: string,
  spoken: boolean
): string {
  return spoken
    ? t('components.native-chat.workerDock.mixedCountSpoken', '{{workers}}, {{commands}}', {
        workers,
        commands
      })
    : t('components.native-chat.workerDock.mixedCount', '{{workers}} · {{commands}}', {
        workers,
        commands
      })
}

/** Join one or more count segments with the locale's visual or spoken separator. */
export function workerDockJoinCounts(
  t: Translate,
  parts: readonly string[],
  spoken: boolean
): string {
  if (parts.length === 0) {
    return ''
  }
  return parts.reduce((acc, part) => workerDockMixedCount(t, acc, part, spoken))
}

export function workerDockAgentGroupLabel(
  t: Translate,
  workers: number,
  subagents: number
): string {
  if (workers && subagents) {
    return t('components.native-chat.workerDock.workersAndSubagentsRegion', 'Workers and subagents')
  }
  if (subagents) {
    return t('components.native-chat.workerDock.subagentsRegion', 'Subagents')
  }
  return t('components.native-chat.workerDock.workersRegion', 'Workers')
}

/** The background group's name: commands, only workflows, or both kinds together. */
export function workerDockBackgroundGroupLabel(
  t: Translate,
  commands: number,
  workflows: number
): string {
  if (!workflows) {
    return t('components.native-chat.workerDock.commandsRegion', 'Background commands')
  }
  return workflows === commands
    ? t('components.native-chat.workerDock.workflowsRegion', 'Workflows')
    : t('components.native-chat.workerDock.tasksRegion', 'Background tasks')
}

export function workerDockRegionLabel(
  t: Translate,
  /** `commands` includes `workflows` and `foreground`, the main agent's own commands. */
  counts: Record<'workers' | 'subagents' | 'commands' | 'foreground' | 'workflows', number>
): string {
  const { workers, subagents, commands, foreground, workflows } = counts
  if (commands && foreground) {
    if (workers && subagents) {
      return t(
        'components.native-chat.workerDock.allMixedCommandsRegion',
        'Workers, subagents, and commands'
      )
    }
    if (workers) {
      return t('components.native-chat.workerDock.mixedCommandsRegion', 'Workers and commands')
    }
    if (subagents) {
      return t(
        'components.native-chat.workerDock.subagentsAndAnyCommandsRegion',
        'Subagents and commands'
      )
    }
    return t('components.native-chat.workerDock.commandsGroup', 'Commands')
  }
  if (commands) {
    if (workers && subagents) {
      return t(
        'components.native-chat.workerDock.allMixedRegion',
        'Workers, subagents, and background commands'
      )
    }
    if (workers) {
      return t('components.native-chat.workerDock.mixedRegion', 'Workers and background commands')
    }
    if (subagents) {
      return t(
        'components.native-chat.workerDock.subagentsAndCommandsRegion',
        'Subagents and background commands'
      )
    }
    return workerDockBackgroundGroupLabel(t, commands, workflows)
  }
  return workerDockAgentGroupLabel(t, workers, subagents)
}

/** The pill and card with no rows: work the provider reports but does not list, or a failed read. */
export function workerDockEmptyCopy(
  t: Translate,
  unlisted: boolean
): { title: string; note: string } {
  return unlisted
    ? {
        title: t('components.native-chat.workerDock.unlisted', 'Background work running'),
        note: t(
          'components.native-chat.workerDock.unlistedDetail',
          'Some background work isn’t listed here'
        )
      }
    : {
        title: t('components.native-chat.workerDock.unread', 'Workers couldn’t load'),
        note: t(
          'components.native-chat.workerDock.unreadDetail',
          'Workers will show here once they load'
        )
      }
}

// A command line read aloud stops here; the details dialog keeps all of it.
const SPOKEN_COMMAND_MAX = 60

/** A row's title as assistive technology hears it, wherever it is spoken (the row, its Stop, the
 *  chip's "latest"): a command line is cut near 60 characters. */
export function workerDockSpokenTitle(kind: string | undefined, title: string): string {
  return kind === 'command' && title.length > SPOKEN_COMMAND_MAX
    ? `${sliceAtCodeUnitLimit(title, SPOKEN_COMMAND_MAX - 1).trimEnd()}…`
    : title
}
