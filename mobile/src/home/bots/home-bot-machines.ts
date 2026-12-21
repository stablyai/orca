import {
  arrangeBotsByMachine,
  effectiveBotMachine,
  newestBotMachineGroups,
  type BotMachineGroups,
  type BotMachineSection
} from '../../../../src/shared/bots/bot-machine-groups'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { HomeBotFolderSource } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-row-views'

/** A loose row, or the rows of a desktop's folder that sit under one machine. */
export type HomeBotMachineUnit<F> =
  | { kind: 'row'; row: HomeBotRow }
  | { kind: 'folder'; key: string; folder: F; rows: readonly HomeBotRow[] }

export type HomeBotMachineSection<F> = BotMachineSection<HomeBotMachineUnit<F>>

/** A computer that keeps this person's layout, and the copy it holds: where an edit is saved. */
export type HomeBotMachineLayoutTarget = {
  key: string
  pairedHostId: string
  executionHost: ExecutionHostId
  baseUpdatedAt: number
}

export type HomeBotMachineLayout<F> = {
  sections: HomeBotMachineSection<F>[]
  /** The layout shown: the newest copy among the computers, or an edit not yet answered. */
  groups: BotMachineGroups
  targets: HomeBotMachineLayoutTarget[]
}

function running(row: HomeBotRow): boolean {
  return row.kind !== 'shared' && row.dot === 'working'
}

function bareId(row: HomeBotRow): string {
  return row.kind === 'bot' ? row.bot.id : row.kind === 'group' ? row.group.id : row.key
}

/** Home's rows under one section per machine, as the desktop's Bots list groups them: the same saved
 *  titles, folds and moves, from whichever computer holds this person's newest layout. Each row sits
 *  under its own machine, also inside a folder, whose rows on two machines are headed under each.
 *  A computer too old to say which machine it is still gets its own section. */
export function homeBotMachineLayout<F extends { id: string }>(
  source: Pick<HomeBotFolderSource, 'routes'>,
  loose: readonly HomeBotRow[],
  folders: readonly { folder: F; rows: readonly HomeBotRow[] }[],
  otherTitle: string,
  unsaved?: BotMachineGroups | null
): HomeBotMachineLayout<F> {
  const copies: BotMachineGroups[] = unsaved ? [unsaved] : []
  const targets: HomeBotMachineLayoutTarget[] = []
  const machineOfRoute = new Map<string, string>()
  const names = new Map<string, string>()
  for (const route of source.routes) {
    const answer = route.answer.kind === 'bots' ? route.answer : undefined
    if (answer?.machineGroups) {
      copies.push(answer.machineGroups)
      targets.push({
        key: route.key,
        pairedHostId: route.pairedHostId,
        executionHost: route.executionHost,
        baseUpdatedAt: answer.machineGroups.updatedAt
      })
    }
    const id = answer?.machine?.id ?? route.installationId ?? `host:${route.key}`
    machineOfRoute.set(route.key, id)
    if (answer?.machine?.name) {
      names.set(id, answer.machine.name)
    }
  }
  const groups = newestBotMachineGroups(copies)
  const homeOf = (row: HomeBotRow | undefined): string | null => {
    const id = row ? machineOfRoute.get(row.computerKey) : undefined
    if (id && row && !names.has(id)) {
      names.set(id, row.hostLabel)
    }
    return id ?? null
  }
  const units: HomeBotMachineUnit<F>[] = loose.map((row) => ({ kind: 'row', row }))
  for (const { folder, rows } of folders) {
    const parts = new Map<string, HomeBotRow[]>()
    for (const row of rows) {
      const machine = effectiveBotMachine(groups, homeOf(row), bareId(row))
      parts.set(machine, [...(parts.get(machine) ?? []), row])
    }
    for (const [machine, members] of parts) {
      units.push({ kind: 'folder', key: `${folder.id}@${machine}`, folder, rows: members })
    }
  }
  const lead = (unit: HomeBotMachineUnit<F>): HomeBotRow | undefined =>
    unit.kind === 'row' ? unit.row : unit.rows[0]
  const sections = arrangeBotsByMachine(units, groups, {
    idOf: (unit) => {
      const row = lead(unit)
      return row ? bareId(row) : ''
    },
    machineOf: (unit) => homeOf(lead(unit)),
    counts: (unit) => {
      const rows = unit.kind === 'row' ? [unit.row] : unit.rows
      const busy = rows.filter(running).length
      return { running: busy, idle: rows.length - busy }
    },
    nameOf: (id) => names.get(id),
    otherTitle
  })
  return { sections, groups, targets }
}
