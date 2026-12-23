import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AgentSessionModPaneResult } from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { NativeChatModPaneLayout } from './NativeChatModPanePanel'
import type { NativeChatModPanes } from './use-native-chat-mod-panes'

const press = (handle: number) => ({ plugin: 'sample-mod', handle })

const PILL = [
  '<svg width="64" height="18" viewBox="0 0 64 18">',
  '<rect x="0.5" y="0.5" width="63" height="17" rx="8.5" fill="#e8f3ea" stroke="#4a9b5c"/>',
  '<text x="32" y="12.5" font-size="10" font-family="sans-serif" text-anchor="middle" fill="#2f6b3c">3 of 5</text>',
  '</svg>'
].join('')

// A sample mod's pane as Claude Code sends it on the wire.
const SAMPLE_TREE = {
  type: 'Box',
  props: { flexDirection: 'column', gap: 1 },
  children: [
    {
      type: 'Box',
      props: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
      children: [
        { type: 'Text', props: { weight: 'semibold' }, children: ['Release 2.4'] },
        { type: 'Svg', props: { source: PILL, alt: '3 of 5 done' } }
      ]
    },
    { type: 'Progress', props: { label: 'Checklist', value: 3, max: 5, valueText: '3 of 5' } },
    {
      type: 'Markdown',
      props: {
        text: 'Waiting on **QA sign-off** and the [changelog](https://example.com/changelog).'
      }
    },
    {
      type: 'Box',
      props: { flexDirection: 'row', gap: 'sm' },
      children: [
        {
          type: 'Button',
          props: { key: 'qa', label: 'Mark QA done', variant: 'primary' },
          press: press(1)
        },
        { type: 'Button', props: { key: 'skip', label: 'Skip' }, press: press(2) }
      ]
    },
    {
      type: 'Select',
      props: {
        key: 'owner',
        label: 'Owner',
        value: 'ana',
        options: [
          { value: 'ana', label: 'Ana' },
          { value: 'ben', label: 'Ben' }
        ]
      },
      press: press(3)
    },
    {
      type: 'Input',
      props: { key: 'note', label: 'Note', placeholder: 'Add a note' },
      press: press(4)
    },
    { type: 'Code', props: { source: 'pnpm release --tag 2.4' } },
    { type: 'Text', props: { dimColor: true }, children: ['Updated 2m ago'] }
  ]
}

const samplePanes: NativeChatModPanes = {
  roster: {
    panes: [
      { id: 'release', title: 'Release checklist', plugin: 'sample-mod' },
      { id: 'notes', title: 'Notes', plugin: 'sample-mod' }
    ],
    shownId: 'release',
    focusedId: null,
    focusRequestedId: null
  },
  revisionOf: () => 0,
  act: (operation) =>
    Promise.resolve<AgentSessionModPaneResult>(
      operation.action === 'render' ? { status: 'ok', tree: SAMPLE_TREE } : { status: 'ok' }
    ),
  hidden: false,
  setHidden: () => {},
  focusRequest: null,
  active: false
}

export const panel = defineFixture({
  width: 860,
  render: () => (
    <div className="flex h-120 w-full flex-col bg-chat-pane [container-type:size]">
      <NativeChatModPaneLayout panes={samplePanes}>
        <div className="flex flex-1 items-center justify-center text-sm text-chat-foreground-faint">
          Transcript
        </div>
      </NativeChatModPaneLayout>
    </div>
  ),
  // The pane draws once the panel has measured itself and the sample render has answered.
  interact: () => new Promise((resolve) => setTimeout(resolve, 400))
})
