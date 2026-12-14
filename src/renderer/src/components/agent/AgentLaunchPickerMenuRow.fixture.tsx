import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { AgentLaunchPickerMenu } from './AgentLaunchPickerMenu'
import type { NewTabAgentMenuModel } from './launch-menu/new-tab-agent-menu-model'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

const grok: AgentPickerEntry = {
  agent: 'grok',
  label: 'Grok',
  rows: [{ kind: 'cli', agent: 'grok' }],
  surfaces: ['terminal'],
  defaultSurface: 'terminal',
  terminal: {},
  structured: {},
  catalog: { origin: 'unknown' },
  catalogRead: 'settled'
}

const model: NewTabAgentMenuModel = {
  state: 'settled',
  rows: grok.rows,
  terminalPending: true,
  detection: {
    detectedIds: ['grok'],
    isLoading: false,
    isRefreshing: false,
    detectionFailed: false,
    needsServerUpdate: false,
    refresh: async () => ['grok']
  }
}

/** A terminal still connecting: the row's status truncates between its name and its shortcut,
 *  which stays at the row's right edge. */
export const terminalPendingShortcut = defineFixture({
  width: 300,
  render: () => (
    <div className="min-h-[160px] bg-background p-4">
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger className="sr-only">+</DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <AgentLaunchPickerMenu
            model={model}
            entries={[grok]}
            hideSearch
            shortcutLabels={new Map([['grok', '⌘4']])}
            runLaunch={() => true}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  ),
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 250))
    const shortcut = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-shortcut"]')
    const row = shortcut?.closest('button')
    if (!shortcut || !row) {
      throw new Error('The launch row shows no shortcut')
    }
    const gap = row.getBoundingClientRect().right - shortcut.getBoundingClientRect().right
    if (gap > 12) {
      throw new Error(`The shortcut sits ${Math.round(gap)}px left of the row's end`)
    }
  }
})
