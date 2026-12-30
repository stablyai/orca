import { useState } from 'react'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { Bot } from '#shared/bot-types'
import type { BotResultPlace, BotResultPlaces } from '#shared/bots/connectors/bot-result-places'
import type { AutomationBotResultsTo } from '#shared/automation-bot-target'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeWorktree } from '../../sidebar/worktree-card-slot-fixture-seeds'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { AutomationEditorDialog, type AutomationDraft } from './AutomationEditorDialog'

const REPO: Repo = {
  id: 'repo-1',
  path: '/Users/me/orca',
  displayName: 'orca',
  badgeColor: '',
  addedAt: 1
}

const NO_BOTS: Bot[] = []

const DRAFT: AutomationDraft = {
  name: 'Weekday repo audit',
  prompt: 'Run the weekly dependency audit and summarize risky changes.',
  agentId: 'claude',
  surface: 'terminal',
  extraAgentArgs: '',
  projectId: REPO.id,
  workspaceMode: 'new_per_run',
  workspaceId: '',
  baseBranch: 'main',
  reuseSession: false,
  precheckCommand: '',
  precheckTimeoutSeconds: '',
  preset: 'weekdays',
  time: '09:00',
  dayOfWeek: '1',
  customSchedule: '',
  savedSchedule: null,
  missedRunGraceMinutes: '',
  scheduleWarning: null,
  bot: null
}

const WORKTREE: Worktree = {
  ...makeWorktree({ id: 'wt-main', name: 'main', agents: [] }, 0),
  repoId: REPO.id
}

// The dialog is sized from the viewport, so a transformed box stands in for the window and the
// dialog takes the same 2rem inset from it.
function Stage({
  windowWidth,
  draft,
  worktrees,
  bots = NO_BOTS
}: {
  windowWidth: number
  draft: AutomationDraft
  worktrees: Worktree[]
  bots?: Bot[]
}): React.JSX.Element {
  const [box, setBox] = useState<HTMLElement | null>(null)
  return (
    <div
      ref={setBox}
      className="relative h-[880px] translate-x-0 bg-background [&_[data-slot=dialog-content]]:w-[calc(100%-2rem)] [&_[data-slot=dialog-content]]:max-w-[1080px]"
      style={{ width: windowWidth }}
    >
      {box ? (
        <PortalContainerContext.Provider value={box}>
          <AutomationEditorDialog
            open
            isEditing
            isSaving={false}
            canSave
            repos={[REPO]}
            projectHostSetups={[]}
            automationYamlHooksByRepoKey={{}}
            getAutomationHooksCacheKey={(repoId) => repoId}
            repoMap={new Map([[REPO.id, REPO]])}
            worktrees={worktrees}
            settings={getDefaultSettings('/tmp')}
            draft={draft}
            bots={bots}
            onProjectChange={() => {}}
            onOpenChange={() => {}}
            onDraftChange={() => {}}
            onSetupDecisionTouched={() => {}}
            onApplyTemplate={() => {}}
            onSave={() => {}}
          />
        </PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

function editorFixture(
  windowWidth: number,
  draft: AutomationDraft = DRAFT,
  worktrees: Worktree[] = []
) {
  return defineFixture({
    width: windowWidth,
    setup: () => stubBots([]),
    render: () => <Stage windowWidth={windowWidth} draft={draft} worktrees={worktrees} />
  })
}

/** A phone-width window: the settings stack under the prompt. */
export const narrow = editorFixture(360)

/** Two columns still fit at a 600px window, so they are kept. */
export const medium = editorFixture(600)

/** A wrapping name and a schedule warning must not squeeze the prompt editor away. */
export const narrowLongName = editorFixture(360, {
  ...DRAFT,
  name: 'Weekday dependency audit across every repository',
  scheduleWarning: 'This schedule was edited outside Orca and will be replaced on save.'
})

/** The default 1080px dialog keeps its two columns. */
export const wide = editorFixture(1112)

/** Its project was removed: Edit opens with empty project and workspace pickers to choose new ones. */
export const projectRemoved = editorFixture(1112, {
  ...DRAFT,
  projectId: 'removed-repo',
  workspaceMode: 'existing',
  workspaceId: 'removed-workspace'
})

/** The same automation after choosing another project and workspace. */
export const projectRetargeted = editorFixture(
  1112,
  { ...DRAFT, workspaceMode: 'existing', workspaceId: WORKTREE.id },
  [WORKTREE]
)

const HARBOR = makeTestBot({
  id: 'bot-harbor',
  name: 'Harbor',
  slack: { appId: 'A1', teamId: 'T1' },
  discordServers: [{ guildId: '7', guildName: 'Tidepool' }]
})
const place = (app: 'slack' | 'discord', id: number, name: string): BotResultPlace => ({
  ref: `${app}:T1:C${id}`,
  app,
  name
})
const DISCORD_PLACES = [place('discord', 81, '#announcements'), place('discord', 82, '#boat-talk')]
const RELEASES = { channel: 'slack:T1:C2', ref: 'slack:T1:C2', label: '#releases' }

function resultsFixture(
  answer: BotResultPlaces,
  resultsTo: AutomationBotResultsTo,
  opens = true,
  search = ''
) {
  return defineFixture({
    width: 1112,
    setup: () => stubBots([HARBOR], undefined, { results: { 'bots.resultPlaces': answer } }),
    render: () => (
      <Stage
        windowWidth={1112}
        worktrees={[]}
        bots={[HARBOR]}
        draft={{
          ...DRAFT,
          name: 'Morning summary',
          prompt: 'Summarize what changed since yesterday in five short points.',
          projectId: '',
          workspaceMode: 'existing',
          bot: { botId: HARBOR.id, runsIn: 'new', resultsTo },
          savedBotAutomation: { name: 'Morning summary', botId: HARBOR.id, on: [] }
        }}
      />
    ),
    interact: async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      if (opens) {
        document.querySelector<HTMLElement>('[aria-label^="Send results to"]')?.click()
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
      if (search) {
        document.execCommand('insertText', false, search)
        await new Promise((resolve) => setTimeout(resolve, 700))
      }
    }
  })
}

export const resultsEmpty = resultsFixture({ places: [] }, 'chat')
export const resultsLong = resultsFixture(
  {
    places: [
      ...Array.from({ length: 200 }, (_, n) => place('slack', 100 + n, `#team-${n + 1}`)),
      ...DISCORD_PLACES
    ]
  },
  'chat'
)
export const resultsOneAppFailed = resultsFixture(
  { places: DISCORD_PLACES, failed: ['slack'] },
  RELEASES
)
export const resultsChannelGone = resultsFixture(
  { places: DISCORD_PLACES, saved: { gone: true } },
  RELEASES,
  false
)

const SLACK_PLACES = [place('slack', 1, '#harbor-team'), place('slack', 2, '#releases')]
const GROUPS: BotResultPlace[] = [
  { ref: 'telegram:800101:-1001', app: 'telegram', name: 'Weekend sailors' },
  { ref: 'lark:cli_1:oc_1', app: 'lark', name: 'Launch planning' }
]
export const resultsSeveralApps = resultsFixture(
  { places: [...SLACK_PLACES, ...DISCORD_PLACES, ...GROUPS] },
  'chat'
)
export const resultsSearch = resultsFixture(
  { places: [...SLACK_PLACES, { ...place('slack', 9, '#release-notes'), joins: true }] },
  'chat',
  true,
  'rele'
)
