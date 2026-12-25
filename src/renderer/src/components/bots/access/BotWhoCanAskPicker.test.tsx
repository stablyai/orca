// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOT_FACE_PATH } from '../../../../../shared/bots/avatars/bot-face-glyph'
import type { Bot, BotMember } from '../../../../../shared/bot-types'
import { BotWhoCanAskPicker } from './BotWhoCanAskPicker'
import type { BotWhoCanAskService } from './BotWhoCanAskList'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const bot: Bot = {
  id: 'reviewer',
  name: 'Reviewer',
  hostId: 'local',
  folder: 'reviewer',
  folderWorkspaceId: 'w1',
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

// Slack's search as the cloud answers it: a person, and another app labelled so.
const service: BotWhoCanAskService = {
  listed: (members) => [...members],
  stamp: { source: 'slack', workspaceId: 'T1' },
  max: 50,
  search: async () => ({
    ok: true,
    value: {
      members: [
        { id: 'U1', name: 'Dana' },
        { id: 'U0CIAPP', name: 'CI (app)', app: true }
      ],
      complete: true
    }
  }),
  errorMessage: (code) => code,
  searchPlaceholder: 'Search people',
  peopleHeading: 'People in Acme',
  noMatch: () => ({ title: 'No one', detail: '' }),
  ownerId: 'U0OWNER',
  ownerName: null,
  kind: 'slack',
  connector: 'Slack',
  workspace: 'Acme',
  outsiders: null,
  notYet: '',
  accessRequests: null
}

describe('the Who can ask picker', () => {
  it('offers other Slack apps beside people, and saves a picked one as an app', async () => {
    const picked = vi.fn<(members: BotMember[]) => void>()
    act(() => {
      root.render(<BotWhoCanAskPicker bot={bot} service={service} owner="You" onPicked={picked} />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    const rows = [...container.querySelectorAll<HTMLElement>('[cmdk-item]')]
    const app = rows.find((row) => row.textContent?.includes('CI (app)'))
    expect(rows.some((row) => row.textContent?.includes('Dana'))).toBe(true)
    expect(app).toBeDefined()
    // Drawn as an app, not by initials.
    expect(app?.querySelector(`path[d="${BOT_FACE_PATH}"]`)).not.toBeNull()

    act(() => app?.click())
    const add = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.startsWith('Add')
    )
    act(() => add?.click())
    expect(picked).toHaveBeenCalledWith([
      { id: 'U0CIAPP', name: 'CI (app)', kind: 'app', source: 'slack', workspaceId: 'T1' }
    ])
  })

  it('lists Feishu groups above people, draws them with Users icon and Group tag, and saves kind=group', async () => {
    const larkService: BotWhoCanAskService = {
      ...service,
      stamp: { source: 'lark', workspaceId: 'cli_a1b2c3d4e5f60001' },
      search: async () => ({
        ok: true,
        value: {
          members: [
            { id: 'oc_release_ops', name: 'Release Ops', group: true },
            { id: 'oc_design_review', name: 'Design Review', group: true },
            { id: 'ou_nora', name: 'Nora Reyes' }
          ],
          complete: true
        }
      }),
      groupsHeading: 'Feishu groups',
      peopleHeading: 'People in Northstar Labs',
      kind: 'lark',
      connector: 'Feishu',
      workspace: 'Northstar Labs'
    }
    const picked = vi.fn<(members: BotMember[]) => void>()
    act(() => {
      root.render(
        <BotWhoCanAskPicker bot={bot} service={larkService} owner="You" onPicked={picked} />
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    const groups = [...container.querySelectorAll<HTMLElement>('[cmdk-group]')]
    expect(groups.map((g) => g.querySelector('[cmdk-group-heading]')?.textContent)).toEqual([
      'Feishu groups',
      'People in Northstar Labs',
      'Can ask'
    ])

    const rows = [...container.querySelectorAll<HTMLElement>('[cmdk-item]')]
    const releaseOps = rows.find((row) => row.textContent?.includes('Release Ops'))
    const nora = rows.find((row) => row.textContent?.includes('Nora Reyes'))
    expect(releaseOps).toBeDefined()
    expect(releaseOps?.textContent).toContain('Group')
    expect(releaseOps?.querySelector('svg.lucide-users')).not.toBeNull()

    act(() => releaseOps?.click())
    const addButton = () =>
      [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.startsWith('Add')
      )
    expect(addButton()?.textContent).toBe('Add 1 group')

    act(() => nora?.click())
    expect(addButton()?.textContent).toBe('Add 2')

    act(() => addButton()?.click())
    expect(picked).toHaveBeenCalledWith([
      {
        id: 'oc_release_ops',
        name: 'Release Ops',
        kind: 'group',
        source: 'lark',
        workspaceId: 'cli_a1b2c3d4e5f60001'
      },
      {
        id: 'ou_nora',
        name: 'Nora Reyes',
        source: 'lark',
        workspaceId: 'cli_a1b2c3d4e5f60001'
      }
    ])
  })
})
