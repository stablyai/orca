import {
  arrangeBotsByMachine,
  botMachineMemberKey,
  effectiveBotMachine,
  OTHER_MACHINE_ID,
  type BotMachineGroups,
  type BotMachineSection
} from '../../../../shared/bots/bot-machine-groups'
import type { FolderRow } from './bot-sidebar-folders'

export type MachineRow = {
  kind: 'machine'
  id: string
  machine: Omit<BotMachineSection<unknown>, 'rows'>
}

/** Where one bot or group chat is listed, and what its menu needs to move it. */
export type BotMachinePlacement = {
  memberKey: string
  homeMachineId: string | null
  machineId: string
  /** Listed under a machine other than the one it runs on. */
  moved: boolean
}

export type BotHostMachine = { id: string; name: string }

/** A host as a machine: what it reports of itself, else its store's installation, else the host this
 *  window knows it as, so a host of an older version still gets its own section. */
export function botMachineOfHost(
  hostId: string,
  reported: BotHostMachine | undefined,
  installationId: string | undefined,
  label: string
): BotHostMachine {
  return {
    id: reported?.id ?? installationId ?? `host:${hostId}`,
    name: reported?.name || label
  }
}

/** The row id of a folder's part under a machine: the folder's own id where its first member sits. */
export function folderPartRowId(folderId: string, machineId: string | null): string {
  return machineId === null ? `folder:${folderId}` : `folder:${folderId}@${machineId}`
}

type MachineFacts<T> = {
  /** The entry's id on its own host, without the host part of its row key. */
  bareId: (entry: T) => string
  /** The machine the entry runs on; undefined when no host is known for it. */
  machineOf: (entry: T) => BotHostMachine | undefined
  running: (entry: T) => boolean
  otherTitle: string
}

/** The list's rows under one header per machine. Each bot sits under its own machine, or the one it
 *  was moved to, also inside a folder: a folder with members on two machines heads its members
 *  under each, and the folder itself is unchanged. An empty folder sits under the first machine.
 *  A folded machine lists no rows. */
export function arrangeMachineRows<T extends { id: string }>(
  rows: readonly (T | FolderRow<T>)[],
  groups: BotMachineGroups,
  facts: MachineFacts<T>
): {
  rows: (T | FolderRow<T> | MachineRow)[]
  visible: T[]
  sections: MachineRow['machine'][]
  placements: Map<string, BotMachinePlacement>
} {
  type Unit = { root: T | FolderRow<T>; lead: T | undefined; members: readonly T[] }
  const isFolder = (row: T | FolderRow<T>): row is FolderRow<T> =>
    'kind' in row && row.kind === 'folder' && 'folder' in row
  const names = new Map<string, string>()
  const homeOf = (entry: T | undefined): string | null => {
    const machine = entry && facts.machineOf(entry)
    if (machine) {
      names.set(machine.id, machine.name)
    }
    return machine?.id ?? null
  }
  const shownAt = (entry: T): string =>
    effectiveBotMachine(groups, homeOf(entry), facts.bareId(entry))
  const units: Unit[] = []
  const filed = new Set<string>()
  for (const row of rows) {
    if (!isFolder(row)) {
      if (!filed.has(row.id)) {
        units.push({ root: row, lead: row, members: [row] })
      }
      continue
    }
    const parts = new Map<string, T[]>()
    for (const member of row.members) {
      filed.add(member.id)
      const machine = shownAt(member)
      parts.set(machine, [...(parts.get(machine) ?? []), member])
    }
    if (!parts.size) {
      units.push({ root: row, lead: undefined, members: [] })
    }
    let first = true
    for (const [machine, members] of parts) {
      const id = folderPartRowId(row.folder.id, first ? null : machine)
      units.push({ root: { ...row, id, members }, lead: members[0], members })
      first = false
    }
  }
  const firstHome = units.map((unit) => homeOf(unit.lead)).find((id) => id !== null) ?? null
  const sections = arrangeBotsByMachine(units, groups, {
    idOf: (unit) => (unit.lead ? facts.bareId(unit.lead) : ''),
    machineOf: (unit) => (unit.lead ? homeOf(unit.lead) : firstHome),
    counts: (unit) => {
      const running = unit.members.filter(facts.running).length
      return { running, idle: unit.members.length - running }
    },
    nameOf: (id) => names.get(id),
    otherTitle: facts.otherTitle
  })
  const out: (T | FolderRow<T> | MachineRow)[] = []
  const visible: T[] = []
  const placements = new Map<string, BotMachinePlacement>()
  for (const { rows: sectionUnits, ...machine } of sections) {
    out.push({ kind: 'machine', id: `machine:${machine.id}`, machine })
    for (const { root, members } of sectionUnits) {
      for (const member of members) {
        const homeMachineId = homeOf(member)
        placements.set(member.id, {
          memberKey: botMachineMemberKey(homeMachineId, facts.bareId(member)),
          homeMachineId,
          machineId: machine.id,
          moved: machine.id !== (homeMachineId ?? OTHER_MACHINE_ID)
        })
      }
      if (machine.folded) {
        continue
      }
      const shown = isFolder(root) && root.folder.folded ? [] : members
      out.push(...(isFolder(root) ? [root, ...shown] : [root]))
      visible.push(...shown)
    }
  }
  return {
    rows: out,
    visible,
    sections: sections.map(({ rows: _rows, ...machine }) => machine),
    placements
  }
}
