import { useEffect, useState } from 'react'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import type { Bot } from '../../../../../shared/bot-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  type BotSettingsHost,
  type BotSettingsPage,
  setBotSettingsPlace
} from './bot-settings-place'
import { BotSettingsView } from './BotSettingsView'

const now = Date.now()
const HOUR = 60 * 60 * 1000

export const builder: Bot = {
  id: 'bot-builder',
  name: 'Bot builder',
  hostId: 'local',
  folder: 'bot-builder',
  folderWorkspaceId: 'fw-builder',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: {},
  google: true,
  skillProjects: ['orca', 'website'],
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

export const repo = (id: string): Repo => ({
  id,
  path: `/Users/owner/globex/${id}`,
  displayName: id,
  badgeColor: '#737373',
  addedAt: 1
})

const SOUL = '# Bot builder\n\nBuilds and maintains Orca bots for the team.\n\n- Short answers.\n'
const MEMORY =
  '# Memory\n\n- 2026-11-06 Releases go out on Tuesdays\n- 2026-11-01 Times in Eastern\n'
const TOPICS = ['archive', 'bots', 'cloud', 'deploys', 'people', 'releases', 'slack'].map(
  (name) => ({ name: `${name}.md`, isDirectory: false, isSymlink: false })
)

function stub(bot: Bot = builder): void {
  stubBots([bot])
  // Connector accounts answer as unlinked ones do.
  const unlinked = { state: async () => ({ ok: false, error: { code: 'not_linked' } }) }
  for (const api of ['botSlack', 'botLinear', 'botGitHub']) {
    Reflect.set(window.api, api, unlinked)
  }
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'bots.activity': () => ({
      activity: {
        workers: [],
        inProgress: [],
        completed: [],
        automations: [],
        waits: [],
        upNext: { state: { running: false, seenAt: 0, lastLookedAt: now - HOUR }, items: [] }
      }
    }),
    'bots.tidyUp.get': () => ({
      tidyUp: {
        setting: { on: true, every: 'night' },
        last: {
          at: now - 2 * HOUR,
          tookMs: 90_000,
          chats: 3,
          rowId: null,
          learned: [],
          replaced: [],
          filed: [],
          moved: 2,
          merged: 1,
          undone: false
        },
        running: false,
        turnedOff: null,
        error: null
      }
    }),
    'bots.tools.list': () => ({
      agent: 'claude',
      own: [
        { name: 'sentry', detail: 'npx @sentry/mcp-server', remote: false },
        { name: 'playwright', detail: 'npx @playwright/mcp', remote: false }
      ],
      inherited: ['linear', 'github', 'notion', 'context7', 'local-notes'].map((name) => ({ name }))
    }),
    'bots.tools.problems': () => ({ problems: {} }),
    'bots.skillProjects.scan': (params) => ({
      projects: (Array.isArray(params.repoIds) ? params.repoIds : []).map((id) => ({
        repoId: String(id),
        name: String(id),
        status: 'local',
        skillsDir: `/Users/owner/globex/${String(id)}/.agents/skills`,
        skills: [{ name: 'electron', description: 'Launch and validate Electron apps' }]
      })),
      ...(params.botId
        ? {
            own: {
              skillsDir: '/Users/owner/.orca/bots/release-notes/skills',
              skills: [
                {
                  name: 'release-notes-style',
                  description: 'House style for release notes',
                  folder: '/Users/owner/.orca/bots/release-notes/skills/release-notes-style',
                  loadedBy: ['claude', 'agents']
                }
              ],
              agentOnly: []
            }
          }
        : {})
    }),
    'bots.memory.history': () => ({ rows: [] }),
    'bots.list': () => ({ bots: [bot] }),
    'bots.share.status': () => ({ status: 'ok', value: [] }),
    'bots.groups.list': () => ({ groups: [] })
  }
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async ({ method, params }: { method: string; params: Record<string, unknown> }) => {
      const answer = answers[method]
      return answer
        ? { ok: true, result: answer(params) }
        : { ok: false, error: { code: 'runtime_error', message: method } }
    }
  })
  withBotConnectorRuntime(window.api)
  Reflect.set(window.api, 'fs', {
    ...window.api.fs,
    readFile: async ({ filePath }: { filePath: string }) => ({
      content: filePath.endsWith('SOUL.md') ? SOUL : MEMORY,
      isBinary: false
    }),
    readDir: async () => TOPICS
  })
}

// What bots.update saved, shown back as the host would: the view re-renders with the saved bot.
export let showSaved: ((saved: Partial<Bot>) => void) | undefined
function View({
  host,
  bot: initial,
  onDispose
}: {
  host: BotSettingsHost
  bot: Bot
  onDispose: () => void
}): React.JSX.Element {
  const [bot, setBot] = useState(initial)
  useEffect(() => {
    showSaved = (saved) => setBot((current) => ({ ...current, ...saved }))
    return () => {
      showSaved = undefined
      onDispose()
    }
  }, [onDispose])
  return (
    <ConfirmationDialogProvider>
      {host === 'panel' ? (
        <div className="flex h-[900px] flex-col bg-sidebar">
          <BotSettingsView bot={bot} host="panel" onExit={() => {}} onDeleted={() => {}} />
        </div>
      ) : (
        <div className="settings-view-shell bg-background px-8 pt-6 pb-12">
          <BotSettingsView bot={bot} host="page" onExit={() => {}} onDeleted={() => {}} />
        </div>
      )}
    </ConfirmationDialogProvider>
  )
}

export const store = {
  repos: [repo('orca'), repo('website')],
  folderWorkspaces: [
    makeFolderWorkspace({
      id: 'fw-builder',
      name: 'Bot builder',
      folderPath: '/Users/owner/.orca/bots/bot-builder'
    })
  ]
}

export function at(
  host: BotSettingsHost,
  page: BotSettingsPage | null,
  width = 380,
  bot: Bot = builder,
  more?: () => void | (() => void)
) {
  let dispose = () => {}
  const onDispose = () => dispose()
  return defineFixture({
    width,
    store,
    setup: () => {
      const api = { ...window.api }
      stub(bot)
      const cleanup = more?.()
      dispose = () => {
        cleanup?.()
        Object.assign(window.api, api)
      }
      setBotSettingsPlace(host, { botId: bot.id, page })
    },
    render: () => <View host={host} bot={bot} onDispose={onDispose} />
  })
}
