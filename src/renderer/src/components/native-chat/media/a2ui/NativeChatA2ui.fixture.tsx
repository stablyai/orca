import { useMemo, type ReactNode } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useAppStore } from '@/store/index'

const OWNER = {
  target: { kind: 'local' as const },
  sessionId: 'fixture-a2ui',
  worktreeId: 'wt-1'
}

const BASIC_CATALOG = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

// The basic-catalog surface criterion 1 names: a Card with a Column, a bound Text and a Button.
const ORDER_SURFACE = {
  version: '1.0',
  createSurface: {
    surfaceId: 'order_summary',
    catalogId: BASIC_CATALOG,
    components: [
      { id: 'root', component: 'Card', child: 'col' },
      { id: 'col', component: 'Column', children: ['headline', 'confirm_btn'] },
      { id: 'headline', component: 'Text', text: { '@path': '/summaryText' } },
      {
        id: 'confirm_btn',
        component: 'Button',
        child: 'confirm_label',
        variant: 'primary',
        action: {
          event: { name: 'confirm_order', context: { orderId: { '@path': '/orderId' } } }
        }
      },
      { id: 'confirm_label', component: 'Text', text: 'Confirm order' }
    ],
    dataModel: { orderId: 'ORD-4821', summaryText: '2 items ready' }
  }
}

// Neighbors a2ui must not disturb: a json fence and inline code beside the surface.
const BASIC_SOURCE = [
  'Your order is ready. The `json` fence and the `inline code` beside the surface stay code:',
  '',
  '```json',
  '{"theme": "dark"}',
  '```',
  '',
  '```a2ui',
  JSON.stringify(ORDER_SURFACE),
  '```'
].join('\n')

// An open fence mid-stream: the body so far is truncated JSON, so the fence renders as code.
const STREAMING_SOURCE = [
  'Streaming in — the fence is still open:',
  '',
  '```a2ui',
  `{"version":"1.0","createSurface":{"surfaceId":"live","catalogId":"${BASIC_CATALOG}",`,
  '"components":[{"id":"root","component":"Text","text":"still arr'
].join('\n')

// The later turn's update has no createSurface of its own; it lands on the first message's live surface.
const CREATE_SOURCE = [
  'First turn creates the surface:',
  '',
  '```a2ui',
  JSON.stringify(ORDER_SURFACE),
  '```'
].join('\n')

const UPDATE_SOURCE = [
  'A later turn updates the same surface:',
  '',
  '```a2ui',
  JSON.stringify({
    version: '1.0',
    updateComponents: {
      surfaceId: 'order_summary',
      components: [{ id: 'headline', component: 'Text', text: 'Order shipped — on its way' }]
    }
  }),
  '```'
].join('\n')

const MALFORMED_SOURCE = [
  'The agent emitted broken JSON:',
  '',
  '```a2ui',
  '{"version":"1.0","createSurface":{"surfaceId":"broken",',
  '```'
].join('\n')

const ATOMS_CATALOG = 'https://a2uicatalog.ai/catalogue/a2ui-atoms-v1.json'

// The atoms criterion: an heading, two bound stat cards and a progress bar from the catalog,
// composed under basic layout with a basic Text beside them.
const DEPLOY_SURFACE = {
  version: '1.0',
  createSurface: {
    surfaceId: 'deploy_status_77',
    catalogId: BASIC_CATALOG,
    components: [
      { id: 'root', component: 'Column', children: ['headline', 'stats', 'chart', 'note'] },
      { id: 'headline', component: 'heading', '@catalogId': ATOMS_CATALOG, text: 'Deploy status' },
      { id: 'stats', component: 'Row', children: ['deploys', 'uptime'] },
      {
        id: 'deploys',
        component: 'stat_card',
        '@catalogId': ATOMS_CATALOG,
        value: { '@path': '/deploys' },
        label: 'Deploys today',
        delta: '+12%',
        is_up: true
      },
      {
        id: 'uptime',
        component: 'stat_card',
        '@catalogId': ATOMS_CATALOG,
        value: '99.98%',
        label: 'Uptime',
        accent: '#22d3ee'
      },
      {
        id: 'chart',
        component: 'progress_bar',
        '@catalogId': ATOMS_CATALOG,
        value: 75,
        label: 'Rollout',
        show_percent: true
      },
      { id: 'note', component: 'Text', text: 'Basic catalog Text beside atoms components.' }
    ],
    dataModel: { deploys: '34' }
  }
}

const ATOMS_SOURCE = [
  'The deploy is rolling out. Drawn by the atoms catalog:',
  '',
  '```a2ui theme=light',
  JSON.stringify(DEPLOY_SURFACE),
  // One message per line: the second lands after the create and moves the bound stat.
  JSON.stringify({
    version: '1.0',
    updateDataModel: { surfaceId: 'deploy_status_77', path: '/deploys', value: '41' }
  }),
  '```'
].join('\n')

// The chat-following theme — no theme= parameter — so the frame tracks the chat's scheme and a
// theme switch repaints it. A basic Button gives the frame's actions a click target; the second
// message lands on the live surface through the session log.
const CHAT_THEME_SURFACE = {
  version: '1.0',
  createSurface: {
    surfaceId: 'deploy_status_77',
    catalogId: BASIC_CATALOG,
    components: [
      {
        id: 'root',
        component: 'Column',
        children: ['headline', 'stats', 'chart', 'confirm_btn', 'draft', 'note']
      },
      { id: 'headline', component: 'heading', '@catalogId': ATOMS_CATALOG, text: 'Deploy status' },
      { id: 'stats', component: 'Row', children: ['deploys', 'uptime'] },
      {
        id: 'deploys',
        component: 'stat_card',
        '@catalogId': ATOMS_CATALOG,
        value: { '@path': '/deploys' },
        label: 'Deploys today',
        delta: '+12%',
        is_up: true
      },
      {
        id: 'uptime',
        component: 'stat_card',
        '@catalogId': ATOMS_CATALOG,
        value: '99.98%',
        label: 'Uptime'
      },
      {
        id: 'chart',
        component: 'progress_bar',
        '@catalogId': ATOMS_CATALOG,
        value: 75,
        label: 'Rollout',
        show_percent: true
      },
      {
        id: 'confirm_btn',
        component: 'Button',
        child: 'confirm_label',
        action: { event: { name: 'confirm_deploy', context: { surface: 'deploy_status_77' } } }
      },
      { id: 'confirm_label', component: 'Text', text: 'Confirm deploy' },
      // The remount probe types into this: the client model a previous frame life held must
      // survive scrolling the surface out of the virtualized window and back.
      { id: 'draft', component: 'TextField', value: { '@path': '/draft' }, label: 'Draft note' },
      { id: 'note', component: 'Text', text: 'Basic Button and Text beside atoms components.' }
    ],
    dataModel: { deploys: '34', draft: '' }
  }
}

const CHAT_THEME_SOURCE = [
  'The chat-following theme variant:',
  '',
  '```a2ui',
  JSON.stringify(CHAT_THEME_SURFACE),
  '```'
].join('\n')

const ATOMS_UPDATE_SOURCE = [
  'A later turn moves the bound stat:',
  '',
  '```a2ui',
  JSON.stringify({
    version: '1.0',
    updateDataModel: { surfaceId: 'deploy_status_77', path: '/deploys', value: '41' }
  }),
  '```'
].join('\n')

function FixtureRow({
  children,
  sessionId = OWNER.sessionId
}: {
  children: ReactNode
  /** A fixture whose surface id another fixture reuses isolates its own session log. */
  sessionId?: string
}): React.JSX.Element {
  const owner = useMemo(
    () => (sessionId === OWNER.sessionId ? OWNER : { ...OWNER, sessionId }),
    [sessionId]
  )
  return (
    <NativeChatVisualOwnerContext.Provider value={owner}>
      <div
        className="native-chat-appearance bg-chat-canvas p-4"
        style={nativeChatAppearanceStyle({})}
      >
        {children}
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
}

function message(content: string, messageId: string): React.JSX.Element {
  return (
    <NativeChatMarkdown
      content={content}
      variant="document"
      visualMessageId={messageId}
      renderCodeBlock={NativeChatCodeBlock}
    />
  )
}

// The lazy host's chunk lands after the first paint; the surface's frame container is its signal.
async function waitForSurface(frame: HTMLElement): Promise<void> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && !frame.querySelector('.a2ui-dark, .a2ui-light')) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

// The atoms frame adds two async hops: the 3.7 MB bundle chunk, then the document's handshake and
// paint. The iframe's arrival is the first signal; the settle wait covers the rest.
async function waitForAtomFrame(frame: HTMLElement): Promise<void> {
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline && frame.querySelector('iframe') === null) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  // A bundle that never loads leaves the host on its fallback: without the throw the runner
  // would capture the fallback and report the fixture ready.
  if (frame.querySelector('iframe') === null) {
    throw new Error('a2ui atoms frame never mounted')
  }
  await new Promise((resolve) => setTimeout(resolve, 2_000))
}

// Default is off, so the on-state is explicit: stub the setting the extension reads.
const enableA2uiSurfaces = (): void => {
  useAppStore.setState((state) =>
    state.settings ? { settings: { ...state.settings, nativeChatA2uiSurfaces: true } } : {}
  )
}

export const basic = defineFixture({
  width: 640,
  setup: enableA2uiSurfaces,
  interact: waitForSurface,
  render: () => <FixtureRow>{message(BASIC_SOURCE, 'msg-basic')}</FixtureRow>
})

// The default-off gate: no stub, the same fence stays a plain code block.
export const surfacesOff = defineFixture({
  width: 640,
  render: () => <FixtureRow>{message(BASIC_SOURCE, 'msg-a2ui-off')}</FixtureRow>
})

export const streaming = defineFixture({
  width: 640,
  setup: enableA2uiSurfaces,
  render: () => <FixtureRow>{message(STREAMING_SOURCE, 'msg-streaming')}</FixtureRow>
})

export const laterTurn = defineFixture({
  width: 640,
  setup: enableA2uiSurfaces,
  interact: waitForSurface,
  render: () => (
    <FixtureRow>
      {message(CREATE_SOURCE, 'msg-later-create')}
      {message(UPDATE_SOURCE, 'msg-later-update')}
    </FixtureRow>
  )
})

export const malformed = defineFixture({
  width: 640,
  setup: enableA2uiSurfaces,
  render: () => <FixtureRow>{message(MALFORMED_SOURCE, 'msg-malformed')}</FixtureRow>
})

export const atoms = defineFixture({
  width: 640,
  setup: enableA2uiSurfaces,
  interact: waitForAtomFrame,
  render: () => <FixtureRow>{message(ATOMS_SOURCE, 'msg-atoms')}</FixtureRow>
})

export const atomsChatTheme = defineFixture({
  width: 640,
  setup: enableA2uiSurfaces,
  interact: waitForAtomFrame,
  render: () => (
    <FixtureRow sessionId="fixture-a2ui-chat-theme">
      {message(CHAT_THEME_SOURCE, 'msg-atoms-chat-theme')}
      {message(ATOMS_UPDATE_SOURCE, 'msg-atoms-chat-theme-update')}
    </FixtureRow>
  )
})
