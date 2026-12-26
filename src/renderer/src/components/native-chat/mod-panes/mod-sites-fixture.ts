import type { AgentSessionModPaneResult } from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { ModSiteStore } from './mod-site-store'

export const press = (handle: number) => ({ plugin: 'sample-mod', handle })

const ENGINE = { type: 'engine', ref: 1 }
// Each site's tree from a sample mod; the tool row keeps Orca's own drawing inside its own.
const SITE_TREES: Record<string, unknown> = {
  AbovePrompt: {
    type: 'Box',
    props: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 1 },
    children: [
      { type: 'Text', props: { color: 'suggestion' }, children: ['Release 2.4 · 3 of 5 done'] },
      { type: 'Button', props: { key: 'next', label: 'Next step' }, press: press(5) }
    ]
  },
  SessionMode: {
    type: 'Box',
    props: { flexDirection: 'row', alignItems: 'center', gap: 1 },
    children: [{ type: 'Text', props: { dimColor: true }, children: ['82 tok/s'] }, ENGINE]
  },
  UserMessage: {
    type: 'Box',
    props: { flexDirection: 'row' },
    children: [{ type: 'Text', props: { color: 'suggestion' }, children: ['▌ '] }, ENGINE]
  },
  ToolUse: {
    type: 'Box',
    props: { flexDirection: 'column' },
    children: [
      ENGINE,
      { type: 'Text', props: { dimColor: true, size: 'footnote' }, children: ['Cost: 0.2 s'] }
    ]
  }
}
export const sampleModSites = new ModSiteStore((operation) =>
  Promise.resolve<AgentSessionModPaneResult>(
    operation.action === 'render-site' && operation.component in SITE_TREES
      ? { status: 'ok', hooked: true, tree: SITE_TREES[operation.component] }
      : { status: 'ok', hooked: false }
  )
)
sampleModSites.setLive(true)

export const sampleModStatus = [{ plugin: 'sample-mod', text: 'Deploy window open until 18:00' }]
