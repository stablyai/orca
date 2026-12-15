import { defineFixture } from '../../component-fixtures/component-fixture'
import { getLegacySearchBindings } from '../../../../shared/keybindings/definitions'
import type {
  KeybindingFileSnapshot,
  KeybindingPlatform,
  SearchShortcutChoiceResult
} from '../../../../shared/keybindings/types'
import { useAppStore } from '@/store'
import WorktreeJumpPalette from './WorktreeJumpPalette'

// An undecided existing profile: Search still on the legacy key, so the palette offers Mod+K.
function undecidedLegacyProfile(platform: KeybindingPlatform): KeybindingFileSnapshot {
  const legacyDefaults = getLegacySearchBindings(platform)
  return {
    path: '/preview/keybindings.json',
    platform,
    exists: false,
    overrides: legacyDefaults,
    defaultOverrides: legacyDefaults,
    commonOverrides: {},
    platformOverrides: {},
    diagnostics: [],
    searchShortcut: { choice: null }
  }
}

async function nextFrame(): Promise<void> {
  await new Promise((resolve) => requestAnimationFrame(resolve))
}

async function clickCardButton(doc: Document, name: string): Promise<void> {
  const button = [...doc.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find(
    (candidate) => candidate.textContent?.startsWith(name)
  )
  button?.click()
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await nextFrame()
  }
}

// The palette portals out of the fixture frame, so narrow it directly to mimic a small window.
function offerCase({
  platform = 'darwin',
  dialogWidth,
  clicks = [],
  outcome = 'applied',
  terminalFirst = false
}: {
  platform?: KeybindingPlatform
  dialogWidth?: number
  clicks?: string[]
  outcome?: SearchShortcutChoiceResult['outcome']
  terminalFirst?: boolean
}) {
  return defineFixture({
    store: {
      activeModal: 'worktree-palette',
      keybindingSnapshot: undecidedLegacyProfile(platform)
    },
    setup: () =>
      useAppStore.setState((state) => ({
        // Bots need a paired runtime the fixture host lacks; the offer doesn't depend on them.
        settings: state.settings && {
          ...state.settings,
          botsEnabled: false,
          terminalShortcutPolicy: terminalFirst ? 'terminal-first' : 'orca-first'
        },
        // No main process here: report each choice as saved without changing the snapshot.
        setSearchShortcutChoice: async () => outcome
      })),
    render: () => <WorktreeJumpPalette />,
    interact: async (frame) => {
      const doc = frame.ownerDocument
      for (let attempt = 0; attempt < 60 && !doc.querySelector('[role="dialog"]'); attempt += 1) {
        await nextFrame()
      }
      const dialog = doc.querySelector<HTMLElement>('[role="dialog"]')
      if (dialog && dialogWidth) {
        // The dialog's own min and max widths would otherwise win over the narrowed width.
        Object.assign(dialog.style, { width: `${dialogWidth}px`, minWidth: '0', maxWidth: 'none' })
      }
      for (const name of clicks) {
        await clickCardButton(doc, name)
      }
    }
  })
}

export const wide = offerCase({})
// Below 500px the card keeps one line of body and the buttons take their own row on its left edge.
export const narrow = offerCase({ dialogWidth: 480 })
export const windowsNarrow = offerCase({ platform: 'win32', dialogWidth: 400 })
export const windowsWide = offerCase({ platform: 'win32' })
// Terminal first already sends Ctrl+K to the terminal, so the body only says the old key still works.
export const windowsTerminalFirst = offerCase({ platform: 'win32', terminalFirst: true })
export const windowsTerminalFirstNarrow = offerCase({
  platform: 'win32',
  terminalFirst: true,
  dialogWidth: 400
})
export const switched = offerCase({ clicks: ['Switch'] })
export const undone = offerCase({ clicks: ['Switch', 'Undo'] })
// Mod+K was taken after the card rendered: the card explains instead of vanishing.
export const refused = offerCase({ clicks: ['Switch'], outcome: 'refused' })
