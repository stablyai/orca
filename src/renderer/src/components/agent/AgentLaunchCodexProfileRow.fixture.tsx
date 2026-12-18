import { Terminal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { AgentLaunchPickerMenu } from './AgentLaunchPickerMenu'
import type { NewTabAgentMenuModel } from './launch-menu/new-tab-agent-menu-model'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

const efforts = ['low', 'medium', 'high'].map((value) => ({ value, label: value }))

// A Codex card on this computer, the host that lists the profiles.
const CODEX: AgentPickerEntry = {
  agent: 'codex',
  label: 'Codex',
  rows: [{ kind: 'cli', agent: 'codex', chat: true }],
  surfaces: ['chat', 'terminal'],
  defaultSurface: 'terminal',
  terminal: {},
  structured: {},
  catalog: {
    origin: 'probe',
    fetchedAt: 1,
    listingNamesConfiguredModel: true,
    models: [
      { id: 'gpt-6-sol', label: 'GPT-6-Sol', isDefault: true, efforts, defaultEffort: 'medium' }
    ]
  },
  catalogRead: 'settled',
  draftTarget: { key: 'fixture', worktreeId: 'fixture-workspace', executionHostId: 'local' }
}

const MODEL: NewTabAgentMenuModel = {
  state: 'settled',
  rows: CODEX.rows,
  detection: {
    detectedIds: ['codex'],
    isLoading: false,
    isRefreshing: false,
    detectionFailed: false,
    needsServerUpdate: false,
    refresh: async () => ['codex']
  }
}

// The host lists seeded profiles; other calls keep the default bridge.
const stubCodexProfiles = (profiles: string[]) => (): void => {
  const runtime = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: (args: Parameters<typeof runtime.call>[0]) =>
      args.method === 'preflight.codexProfiles'
        ? Promise.resolve({ ok: true, result: { profiles, profileHomeBinding: 'a'.repeat(64) } })
        : runtime.call(args)
  })
}

const TWO_PROFILES = ['local', 'work']
const TEN_PROFILES = [
  'local',
  'work',
  'gpu-box',
  'staging',
  'review',
  'research',
  'cheap',
  'fast-mini',
  'eu-proxy',
  'oss-120b'
]

function CodexCard(): React.JSX.Element {
  return (
    <div className="min-h-[520px] bg-background p-4">
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger className="sr-only">+</DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <AgentLaunchPickerMenu
            model={MODEL}
            entries={[CODEX]}
            hideSearch
            runLaunch={() => true}
          />
          <div className="flex items-center gap-2 px-2 py-1.5 text-sm">
            <Terminal className="size-4" />
            Terminal
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 200))
const openCard = async () => {
  document.querySelector<HTMLElement>('[aria-label="Configure Codex"]')?.click()
  for (
    let i = 0;
    i < 50 && !document.querySelector('[data-agent-launch-setup] [contenteditable]');
    i++
  ) {
    await settle()
  }
  await settle()
}

const openProfileMenu = async () => {
  document
    .querySelector<HTMLElement>('[aria-label^="Profile: "]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await settle()
}

// The card keeps its draft between fixtures, so each one picks its profile.
const pickProfile = async (label: string) => {
  await openCard()
  await openProfileMenu()
  ;[...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find((item) => item.textContent?.trim() === label)
    ?.click()
  await settle()
  // The menu returns focus to its trigger; a closed row shows no focus ring.
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur()
  }
}

/** The Codex card with the Profile row: No profile, local, work. */
export const profileRow = defineFixture({
  width: 760,
  setup: stubCodexProfiles(TWO_PROFILES),
  render: () => <CodexCard />,
  interact: () => pickProfile('No profile')
})

/** A chosen profile: the Launch buttons offer what this host can open with it. */
export const profileChosen = defineFixture({
  width: 760,
  setup: stubCodexProfiles(TWO_PROFILES),
  render: () => <CodexCard />,
  interact: () => pickProfile('work')
})

/** Ten profiles fit the card: the open list scrolls, the row keeps one line. */
export const manyProfiles = defineFixture({
  width: 760,
  setup: stubCodexProfiles(TEN_PROFILES),
  render: () => <CodexCard />,
  interact: async () => {
    await pickProfile('work')
    await openProfileMenu()
  }
})
