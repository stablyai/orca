import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  AgentSessionCallMcpAppViewToolResult,
  AgentSessionReadMcpAppViewResult,
  McpAppToolResult
} from '../../../../../shared/mcp-apps/mcp-app-view-record'
import {
  NativeChatVisualOwnerContext,
  type NativeChatVisualOwner
} from '../media/visuals/native-chat-visual-owner'
import { fixtureParam } from '../native-chat-timeline-fixture-data'
import { MCP_APP_VIEW_FIXTURE_HTML } from './native-chat-mcp-app-view-fixture-document'
import { NativeChatMcpAppViewCard } from './NativeChatMcpAppViewCard'

const OWNER: NativeChatVisualOwner = {
  target: { kind: 'local' },
  sessionId: 'fixture-chat',
  worktreeId: 'fixture-worktree',
  tabId: 'fixture-tab'
}
const APP = { server: 'fixture', tool: 'show_counter', resourceUri: 'ui://fixture/counter.html' }

function counted(count: number): McpAppToolResult {
  return { content: [{ type: 'text', text: `Count is ${count}` }], structuredContent: { count } }
}

/** Answers the view's reads and calls as a chat host would, keyed by the fixture's tool call id. */
function setup(): void {
  let count = 3
  const read = (callId: string): AgentSessionReadMcpAppViewResult => {
    if (callId === 'at-rest') {
      return { ok: false, error: 'not_running' }
    }
    return {
      ok: true,
      view: {
        ...APP,
        html: MCP_APP_VIEW_FIXTURE_HTML,
        htmlLength: MCP_APP_VIEW_FIXTURE_HTML.length,
        input: { label: 'Release checklist' },
        result: callId === 'running' ? null : counted(count),
        toolDefinition: { name: 'show_counter', title: 'Counter' },
        canCallTools: true,
        canReadResources: true
      }
    }
  }
  const call = (callId: string): AgentSessionCallMcpAppViewToolResult => {
    if (callId === 'refused') {
      return { ok: false, error: 'refused', message: 'The tool did not run: denied.' }
    }
    count += 1
    return { ok: true, result: counted(count) }
  }
  const answers: Record<string, (params: unknown) => unknown> = {
    'agentSession.readMcpAppView': (params) => read(fixtureParam(params, 'callId')),
    'agentSession.callMcpAppViewTool': (params) => call(fixtureParam(params, 'callId'))
  }
  const runtimeCall = window.api.runtime.call
  window.api.runtime.call = async (args) => {
    const answer = answers[args.method]
    return answer
      ? { id: args.method, ok: true, _meta: { runtimeId: 'fixture' }, result: answer(args.params) }
      : runtimeCall(args)
  }
}

function Card({ callId, ended = true }: { callId: string; ended?: boolean }): React.JSX.Element {
  return (
    <NativeChatVisualOwnerContext.Provider value={OWNER}>
      <div className="bg-chat-pane p-4">
        <NativeChatMcpAppViewCard owner={OWNER} callId={callId} app={APP} ended={ended} />
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
}

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function pressInView(frame: HTMLElement, id: string): void {
  // The view has no origin, so the fixture reaches its buttons only by asking the frame to press them.
  frame
    .querySelector<HTMLIFrameElement>('iframe')
    ?.contentWindow?.postMessage({ fixturePress: id }, '*')
}

/** The view with its input and result, sized to what it reports. */
export const shown = defineFixture({
  width: 640,
  setup,
  render: () => <Card callId="shown" />,
  interact: () => settle(600)
})

export const shownNarrow = defineFixture({
  width: 340,
  setup,
  render: () => <Card callId="shown-narrow" />,
  interact: () => settle(600)
})

/** While its tool runs the view has its input and waits for the result. */
export const toolRunning = defineFixture({
  width: 640,
  setup,
  render: () => <Card callId="running" ended={false} />,
  interact: () => settle(600)
})

/** The document was never read and the chat's agent is at rest. */
export const agentAtRest = defineFixture({
  width: 640,
  setup,
  render: () => <Card callId="at-rest" />,
  interact: () => settle(300)
})

/** The person denied the view's tool call. */
export const callRefused = defineFixture({
  width: 640,
  setup,
  render: () => <Card callId="refused" />,
  interact: async (frame) => {
    await settle(600)
    pressInView(frame, 'add')
    await settle(300)
  }
})

/** The view saved context for the model, which waits for the person's next message. */
export const contextAttached = defineFixture({
  width: 640,
  setup,
  render: () => <Card callId="context" />,
  interact: async (frame) => {
    await settle(600)
    pressInView(frame, 'save')
    await settle(300)
  }
})
