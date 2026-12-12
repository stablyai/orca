import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { QuickCommandEditorForm } from './QuickCommandEditorForm'
import { createEmptyQuickCommandDraft, draftToQuickCommand } from './quick-command-draft'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../components/composer-input/TextField', () => ({
  TextField: (props: Record<string, unknown>) => createElement('TextField', props)
}))
vi.mock('../../components/composer-input/MessageBox', () => ({
  MessageBox: (props: Record<string, unknown>) => createElement('MessageBox', props)
}))
vi.mock('../../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('../../components/controls/MobileSwitch', () => ({ MobileSwitch: () => null }))
vi.mock('../../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children: ReactNode }) => createElement('ListGroup', null, children),
  ListRow: () => null,
  SectionHeader: () => null
}))
vi.mock('../../settings/settings-screen-frame', () => ({ SettingsNote: () => null }))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({ HostUpdateNotice: () => null }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback,
  useMobileUiLocale: () => 'en-US'
}))

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

const LABEL_CAP = 80
const COMMAND_CAP = 4000

function renderEditor(
  draft: ReturnType<typeof createEmptyQuickCommandDraft>,
  onChange: (patch: unknown) => void
) {
  act(() => {
    tree = create(
      createElement(QuickCommandEditorForm, {
        draft,
        error: null,
        repoId: null,
        repoName: null,
        agentPromptMaxLength: null,
        onChange,
        onOpenAgentPicker: () => {}
      })
    )
  })
  return tree!
}

function propsOf(renderer: ReactTestRenderer, name: string) {
  return renderer.root.find((node) => String(node.type) === name).props
}

it('caps a pasted label in JS without splitting an emoji', () => {
  const draft = { ...createEmptyQuickCommandDraft({ type: 'global' }), command: 'npm run dev' }
  let patch: Record<string, unknown> = {}
  const renderer = renderEditor(draft, (update) => {
    patch = update as Record<string, unknown>
  })
  const field = propsOf(renderer, 'TextField')
  // A native maxLength would cut by UTF-16 unit before JS ever sees the value.
  expect(field.maxLength).toBeUndefined()
  act(() => field.onChangeText(`${'a'.repeat(LABEL_CAP - 1)}🚀`))
  expect(patch).toEqual({ label: 'a'.repeat(LABEL_CAP - 1) })
})

it('caps command text in JS without splitting an emoji', () => {
  const draft = { ...createEmptyQuickCommandDraft({ type: 'global' }), label: 'Build' }
  let patch: Record<string, unknown> = {}
  const renderer = renderEditor(draft, (update) => {
    patch = update as Record<string, unknown>
  })
  act(() => propsOf(renderer, 'MessageBox').onChangeText(`${'b'.repeat(COMMAND_CAP - 1)}🚀`))
  expect(patch).toEqual({ command: 'b'.repeat(COMMAND_CAP - 1) })
})

it('saves a draft past the cap without a lone surrogate in its label or command', () => {
  const built = draftToQuickCommand({
    ...createEmptyQuickCommandDraft({ type: 'global' }),
    label: `${'a'.repeat(LABEL_CAP - 1)}🚀`,
    command: `${'b'.repeat(COMMAND_CAP - 1)}🚀`
  })
  expect(built?.label).toBe('a'.repeat(LABEL_CAP - 1))
  expect(built?.command).toBe('b'.repeat(COMMAND_CAP - 1))
})
