import { describe, expect, it } from 'vitest'
import {
  EMPTY_BOT_MACHINE_GROUPS,
  foldBotMachine,
  moveBotsToMachine,
  renameBotMachine,
  type BotMachineGroups
} from '../../../../shared/bots/bot-machine-groups'
import type { BotFolder, FolderRow } from './bot-sidebar-folders'
import { arrangeMachineRows, botMachineOfHost } from './bot-sidebar-machines'

const RS = 'aaaaaaaa-0000-4000-8000-000000000001'
const MAC = 'bbbbbbbb-0000-4000-8000-000000000002'
const machines: Record<string, { id: string; name: string }> = {
  'runtime:rs': { id: RS, name: 'build-server-4000' },
  local: { id: MAC, name: 'macbook' }
}
type Entry = { id: string; busy?: boolean }
const entry = (host: string, id: string, busy = false): Entry => ({ id: `${host}/${id}`, busy })
const folderRow = (id: string, members: Entry[], folded = false): FolderRow<Entry> => {
  const folder: BotFolder = { id, name: id, icon: 'Layers', folded, keys: members.map((m) => m.id) }
  return { kind: 'folder', id: `folder:${id}`, folder, members }
}
const arrange = (
  rows: (Entry | FolderRow<Entry>)[],
  groups: BotMachineGroups = EMPTY_BOT_MACHINE_GROUPS
) =>
  arrangeMachineRows(rows, groups, {
    bareId: (e) => e.id.slice(e.id.lastIndexOf('/') + 1),
    machineOf: (e) => machines[e.id.slice(0, e.id.lastIndexOf('/'))],
    running: (e) => e.busy === true,
    otherTitle: 'Other'
  })
const ids = (rows: ReturnType<typeof arrange>['rows']) => rows.map((row) => row.id)

const foreman = entry('runtime:rs', 'foreman', true)
const vanpelt = entry('runtime:rs', 'vanpelt-builder')
const keyescrow = entry('runtime:rs', 'keyescrow-builder', true)
const builder = vanpelt
const assistant = entry('local', 'assistant')
const stray = entry('ssh:gone', 'stray')

describe('arrangeMachineRows', () => {
  it('puts a header before each machine’s rows, with running and idle counts', () => {
    const result = arrange([foreman, assistant, builder, stray])
    expect(ids(result.rows)).toEqual([
      `machine:${RS}`,
      foreman.id,
      builder.id,
      `machine:${MAC}`,
      assistant.id,
      'machine:other',
      stray.id
    ])
    expect(result.sections.map((s) => [s.title, s.running, s.idle])).toEqual([
      ['build-server-4000', 1, 1],
      ['macbook', 0, 1],
      ['Other', 0, 1]
    ])
  })

  it('shows a header for a single machine and for bots with no known machine alone', () => {
    expect(ids(arrange([foreman]).rows)).toEqual([`machine:${RS}`, foreman.id])
    expect(ids(arrange([stray]).rows)).toEqual(['machine:other', stray.id])
  })

  it('lists nothing under a folded machine but still counts and places its bots', () => {
    const result = arrange(
      [foreman, builder, assistant],
      foldBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, true, 1)
    )
    expect(ids(result.rows)).toEqual([`machine:${RS}`, `machine:${MAC}`, assistant.id])
    expect(result.visible).toEqual([assistant])
    expect(result.sections[0]).toMatchObject({ folded: true, running: 1, idle: 1 })
    expect(result.placements.get(builder.id)?.machineId).toBe(RS)
  })

  it('moves a bot under the chosen machine and marks it as moved', () => {
    const before = arrange([foreman, builder, assistant]).placements.get(builder.id)!
    const groups = moveBotsToMachine(
      EMPTY_BOT_MACHINE_GROUPS,
      [{ key: before.memberKey, homeMachineId: before.homeMachineId }],
      MAC,
      1
    )
    const result = arrange([foreman, builder, assistant], groups)
    expect(ids(result.rows)).toEqual([
      `machine:${RS}`,
      foreman.id,
      `machine:${MAC}`,
      builder.id,
      assistant.id
    ])
    expect(result.placements.get(builder.id)).toMatchObject({
      machineId: MAC,
      homeMachineId: RS,
      moved: true
    })
    expect(result.placements.get(foreman.id)?.moved).toBe(false)
  })

  it('heads a mixed folder’s members under each member’s machine and leaves the folder as it was', () => {
    const folder = folderRow('builders', [vanpelt, assistant, keyescrow])
    const keys = [...folder.folder.keys]
    const result = arrange([foreman, folder, vanpelt, assistant, keyescrow])
    expect(ids(result.rows)).toEqual([
      `machine:${RS}`,
      foreman.id,
      'folder:builders',
      vanpelt.id,
      keyescrow.id,
      `machine:${MAC}`,
      `folder:builders@${MAC}`,
      assistant.id
    ])
    expect(result.sections.map((s) => [s.title, s.running, s.idle])).toEqual([
      ['build-server-4000', 2, 1],
      ['macbook', 0, 1]
    ])
    expect(folder.folder.keys).toEqual(keys)
    expect(folder.members).toEqual([vanpelt, assistant, keyescrow])
    const parts = result.rows.filter((row) => 'folder' in row)
    expect(parts.every((part) => 'folder' in part && part.folder === folder.folder)).toBe(true)
  })

  it('follows a move for a bot inside a folder', () => {
    const folder = folderRow('builders', [vanpelt, keyescrow])
    const before = arrange([folder, vanpelt, keyescrow]).placements.get(keyescrow.id)!
    const groups = moveBotsToMachine(
      EMPTY_BOT_MACHINE_GROUPS,
      [{ key: before.memberKey, homeMachineId: before.homeMachineId }],
      MAC,
      1
    )
    const result = arrange([folder, vanpelt, keyescrow, assistant], groups)
    expect(ids(result.rows)).toEqual([
      `machine:${RS}`,
      'folder:builders',
      vanpelt.id,
      `machine:${MAC}`,
      `folder:builders@${MAC}`,
      keyescrow.id,
      assistant.id
    ])
    expect(result.placements.get(keyescrow.id)).toMatchObject({ machineId: MAC, moved: true })
  })

  it('keeps a folded folder’s members out of the visible rows and an empty folder in the list', () => {
    const folded = folderRow('quiet', [assistant], true)
    const empty = folderRow('empty', [])
    const result = arrange([foreman, folded, empty])
    expect(ids(result.rows)).toEqual([
      `machine:${RS}`,
      foreman.id,
      empty.id,
      `machine:${MAC}`,
      folded.id
    ])
    expect(result.visible).toEqual([foreman])
  })

  it('gives every row a unique id', () => {
    const folder = folderRow('builders', [vanpelt, assistant, stray])
    const all = ids(arrange([folder, vanpelt, assistant, stray]).rows)
    expect(new Set(all).size).toBe(all.length)
  })

  it('shows the saved title', () => {
    const groups = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'RS4000', 1)
    expect(arrange([foreman], groups).sections[0]).toMatchObject({ title: 'RS4000', titled: true })
  })
})

describe('botMachineOfHost', () => {
  const reported = { id: RS, name: 'build-server-4000' }

  it('uses what the host reports of itself', () => {
    expect(botMachineOfHost('runtime:rs', reported, 'other-install', 'RS')).toEqual(reported)
  })

  it('groups an older host by its installation and names it as this window does', () => {
    expect(botMachineOfHost('runtime:rs', undefined, RS, 'RS4000 server')).toEqual({
      id: RS,
      name: 'RS4000 server'
    })
  })

  it('still gives a host with no installation id its own section, never Other', () => {
    const machine = botMachineOfHost('runtime:vanpelt', undefined, undefined, 'VanPelt')
    expect(machine).toEqual({ id: 'host:runtime:vanpelt', name: 'VanPelt' })
    const older = new Map([
      ['runtime:vanpelt', machine],
      [
        'runtime:keyescrow',
        botMachineOfHost('runtime:keyescrow', undefined, undefined, 'KeyEscrow')
      ]
    ])
    const rows = [
      entry('runtime:vanpelt', 'vanpelt-builder'),
      entry('runtime:keyescrow', 'keyescrow-builder')
    ]
    const result = arrangeMachineRows(rows, EMPTY_BOT_MACHINE_GROUPS, {
      bareId: (e) => e.id.slice(e.id.lastIndexOf('/') + 1),
      machineOf: (e) => older.get(e.id.slice(0, e.id.lastIndexOf('/'))),
      running: () => false,
      otherTitle: 'Other'
    })
    expect(result.sections.map((s) => s.title)).toEqual(['VanPelt', 'KeyEscrow'])
  })
})
