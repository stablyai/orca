// Home groups its bots by machine as the desktop does, from the layout the person's computers keep.
import { expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import {
  EMPTY_BOT_MACHINE_GROUPS,
  botMachineMemberKey,
  foldBotMachine,
  moveBotsToMachine,
  renameBotMachine,
  type BotMachineGroups
} from '../../../../src/shared/bots/bot-machine-groups'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/host-bots-read'
import { phoneBotSchema } from '../../bots/host-bots-operations'
import type { Translate } from '../../i18n/mobile-i18n'
import { homeBotMachineLayout } from './home-bot-machines'
import { homeBotRows } from './home-bot-rows'
import type { HomeComputerBots } from './home-bots-query'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only invoke t(key, fallback).
const t = ((_key: string, fallback: string) => fallback) as Translate
const SERVER: ExecutionHostId = 'runtime:rs4000'
const MAC = 'install-mac'
const RS = 'install-rs'

function computer(
  executionHost: ExecutionHostId,
  installationId: string,
  botIds: readonly string[],
  machine?: { name: string; groups?: BotMachineGroups }
) {
  return {
    key: hostBotsKey('mac', executionHost),
    pairedHostId: 'mac',
    executionHost,
    installationId,
    ...(executionHost === LOCAL_EXECUTION_HOST_ID ? {} : { serverLabel: 'Server' }),
    answer: {
      kind: 'bots' as const,
      bots: botIds.map((id) =>
        phoneBotSchema.parse({
          id,
          name: id,
          folder: id,
          folderWorkspaceId: id,
          agent: 'claude',
          paused: false,
          avatar: null,
          notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
          members: [],
          slack: null,
          linear: null,
          github: null,
          google: false
        })
      ),
      hideBotCreated: false,
      view: DEFAULT_BOT_SIDEBAR_VIEW,
      enabled: true,
      takesCreate: true,
      takesTemplates: true,
      waits: {},
      needsYou: {},
      ...(machine
        ? {
            machine: { id: installationId, name: machine.name },
            ...(machine.groups ? { machineGroups: machine.groups } : {})
          }
        : {})
    }
  }
}

function layout(
  answers: readonly ReturnType<typeof computer>[],
  options: { folder?: readonly string[]; unsaved?: BotMachineGroups } = {}
) {
  const read: HomeComputerBots = {
    answers: [...answers],
    groupsByKey: {},
    accessRequests: {},
    epoch: 'e1',
    readAt: 1
  }
  const bots = homeBotRows({
    hosts: [{ id: 'mac', name: 'MacBook', installationId: MAC }],
    hostStates: { mac: 'connected' as const },
    unreachableHosts: new Set(),
    botsByHost: { mac: read },
    freshHosts: new Set(['mac']),
    kept: {},
    hydrated: new Set(['mac']),
    worktreeInfo: {},
    now: 2000,
    t
  })
  const filed = bots.rows.filter((row) => options.folder?.includes(row.title))
  const loose = bots.rows.filter((row) => !filed.includes(row))
  const folders = filed.length ? [{ folder: { id: 'builders' }, rows: filed }] : []
  return homeBotMachineLayout(bots.folderSource, loose, folders, 'Other', options.unsaved)
}

function sections(...args: Parameters<typeof layout>) {
  return layout(...args).sections.map((section) => ({
    title: section.title,
    folded: section.folded,
    bots: section.rows
      .flatMap((unit) => (unit.kind === 'row' ? [unit.row] : unit.rows))
      .map((row) => row.title)
      .sort(),
    total: section.running + section.idle
  }))
}

it('lists each computer’s bots under its own name without any saved layout', () => {
  expect(
    sections([
      computer(LOCAL_EXECUTION_HOST_ID, MAC, ['assistant'], { name: 'macbook' }),
      computer(SERVER, RS, ['foreman', 'vanpelt-builder', 'keyescrow-builder'], {
        name: 'build-server-4000'
      })
    ])
  ).toEqual(
    expect.arrayContaining([
      { title: 'macbook', folded: false, bots: ['assistant'], total: 1 },
      {
        title: 'build-server-4000',
        folded: false,
        bots: ['foreman', 'keyescrow-builder', 'vanpelt-builder'],
        total: 3
      }
    ])
  )
})

it('shows the titles, folds and moves saved from the desktop', () => {
  let groups = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'RS4000', 10)
  groups = foldBotMachine(groups, RS, true, 11)
  groups = moveBotsToMachine(
    groups,
    [{ key: botMachineMemberKey(RS, 'keyescrow-builder'), homeMachineId: RS }],
    MAC,
    12
  )
  const listed = sections([
    computer(LOCAL_EXECUTION_HOST_ID, MAC, ['assistant'], { name: 'macbook' }),
    computer(SERVER, RS, ['foreman', 'vanpelt-builder', 'keyescrow-builder'], {
      name: 'build-server-4000',
      groups
    })
  ])
  expect(listed).toEqual(
    expect.arrayContaining([
      { title: 'macbook', folded: false, bots: ['assistant', 'keyescrow-builder'], total: 2 },
      { title: 'RS4000', folded: true, bots: ['foreman', 'vanpelt-builder'], total: 2 }
    ])
  )
})

it('takes the newest layout when two computers hold different copies', () => {
  const older = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'Old name', 10)
  const newer = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'RS4000', 20)
  const listed = sections([
    computer(LOCAL_EXECUTION_HOST_ID, MAC, ['assistant'], { name: 'macbook', groups: older }),
    computer(SERVER, RS, ['foreman'], { name: 'build-server-4000', groups: newer })
  ])
  expect(listed.map((section) => section.title).sort()).toEqual(['RS4000', 'macbook'])
})

it('groups an older computer’s bots by its installation, named as Home names it', () => {
  const [section] = sections([computer(LOCAL_EXECUTION_HOST_ID, MAC, ['assistant'])])
  expect(section).toMatchObject({ bots: ['assistant'], total: 1 })
  expect(section?.title).not.toBe('Other')
})

it('heads a folder’s rows under each row’s own machine', () => {
  const result = layout(
    [
      computer(LOCAL_EXECUTION_HOST_ID, MAC, ['assistant'], { name: 'macbook' }),
      computer(SERVER, RS, ['vanpelt-builder', 'keyescrow-builder'], { name: 'build-server-4000' })
    ],
    { folder: ['assistant', 'vanpelt-builder', 'keyescrow-builder'] }
  )
  const parts = result.sections.map((section) => [
    section.title,
    section.rows.map((unit) =>
      unit.kind === 'folder' ? [unit.folder.id, unit.rows.map((row) => row.title).sort()] : null
    )
  ])
  expect(parts).toEqual(
    expect.arrayContaining([
      ['macbook', [['builders', ['assistant']]]],
      ['build-server-4000', [['builders', ['keyescrow-builder', 'vanpelt-builder']]]]
    ])
  )
  const keys = result.sections.flatMap((section) =>
    section.rows.flatMap((unit) => (unit.kind === 'folder' ? [unit.key] : []))
  )
  expect(new Set(keys).size).toBe(2)
})

it('names the computers that keep the layout, with the copy each holds, as where a fold is saved', () => {
  const held = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'RS4000', 20)
  const result = layout([
    computer(LOCAL_EXECUTION_HOST_ID, MAC, ['assistant'], { name: 'macbook' }),
    computer(SERVER, RS, ['foreman'], { name: 'build-server-4000', groups: held })
  ])
  expect(result.targets).toEqual([
    {
      key: hostBotsKey('mac', SERVER),
      pairedHostId: 'mac',
      executionHost: SERVER,
      baseUpdatedAt: 20
    }
  ])
  expect(result.groups).toEqual(held)
})

it('shows a fold made on the phone before its computers answer, then the newer saved layout', () => {
  const held = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'RS4000', 20)
  const answers = (groups: BotMachineGroups) => [
    computer(SERVER, RS, ['foreman'], { name: 'build-server-4000', groups })
  ]
  const unsaved = foldBotMachine(held, RS, true, 30)
  expect(sections(answers(held), { unsaved })[0]).toMatchObject({ title: 'RS4000', folded: true })
  // The desktop unfolded and renamed it afterwards: its copy is newer than the phone's edit.
  const newer = renameBotMachine(foldBotMachine(unsaved, RS, false, 40), RS, 'Build box', 41)
  expect(sections(answers(newer), { unsaved })[0]).toMatchObject({
    title: 'Build box',
    folded: false
  })
})

it('gives a computer too old to report itself its own section', () => {
  const old = { ...computer(SERVER, RS, ['vanpelt-builder']), installationId: undefined }
  const [section] = sections([old])
  expect(section).toMatchObject({ bots: ['vanpelt-builder'], total: 1 })
  expect(section?.title).not.toBe('Other')
})
