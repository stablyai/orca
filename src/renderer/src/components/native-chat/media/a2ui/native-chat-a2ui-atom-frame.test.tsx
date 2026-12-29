// @vitest-environment happy-dom
// The atoms frame's initialization flush. A buffered replay carries a root restore of the snapshot
// it spliced against; a newer departing snapshot lands before the document initializes. The flush
// rebuilds the feed against the newer snapshot instead of posting the stale restore on top of it.
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { A2uiWireMessage } from '#shared/native-chat/a2ui/native-chat-a2ui-schemas'
import type { A2uiTranscriptRank } from '#shared/native-chat/a2ui/native-chat-a2ui-order'
import { A2uiAtomSurfaceFrame } from './A2uiAtomSurfaceFrame'
import {
  a2uiSessionGeneration,
  recordA2uiAtomFence,
  releaseA2uiAtomSession,
  saveA2uiClientModel
} from './native-chat-a2ui-atom-surfaces'

const mocks = vi.hoisted(
  (): {
    post: ReturnType<typeof vi.fn>
    deliver: ((data: unknown) => void) | undefined
  } => ({
    post: vi.fn(),
    deliver: undefined
  })
)

// The link is the frame's only window into the document: post carries the feed, and deliver hands
// the document's messages back. Capturing both drives the handshake by hand.
vi.mock('../../mcp-apps/mcp-app-document-link', () => ({
  attachMcpAppDocumentLink: (
    _frame: HTMLIFrameElement,
    _proof: string,
    deliver: (data: unknown) => void
  ) => {
    mocks.deliver = deliver
    return { post: mocks.post, connected: () => true, dispose: () => {} }
  }
}))

vi.mock('./native-chat-a2ui-renderer-bundle', () => ({
  loadA2uiRendererBundle: () => Promise.resolve('<html><body></body></html>')
}))

const rank = (sequence: number): A2uiTranscriptRank => ({ space: 0, sequence, index: 0 })
const BASIC_CATALOG = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const SESSION = 'frame-init-session'

const ATOMS_CREATE: A2uiWireMessage = {
  version: '1.0',
  createSurface: {
    surfaceId: 'order_summary',
    catalogId: BASIC_CATALOG,
    components: [{ id: 'root', component: 'text_field' }],
    dataModel: { x: 'original' }
  }
}
const DELIVERED_WRITE: A2uiWireMessage = {
  version: '1.0',
  updateDataModel: { surfaceId: 'order_summary', path: '/x', value: 'delivered' }
}
const LATE_WRITE: A2uiWireMessage = {
  version: '1.0',
  updateDataModel: { surfaceId: 'order_summary', path: '/y', value: 'late' }
}

afterEach(() => {
  cleanup()
  mocks.post.mockClear()
  mocks.deliver = undefined
  releaseA2uiAtomSession(SESSION)
})

describe('A2uiAtomSurfaceFrame initialization', () => {
  it('rebuilds a buffered replay against the newer departing snapshot', async () => {
    const generation = a2uiSessionGeneration(SESSION)
    recordA2uiAtomFence(SESSION, [ATOMS_CREATE], rank(0))
    recordA2uiAtomFence(SESSION, [DELIVERED_WRITE], rank(2))
    // The departing frame's snapshot A: the registration feed splices its root restore against it.
    saveA2uiClientModel(SESSION, 'order_summary', { x: 'a-model' }, rank(1), generation)

    const { container } = render(
      <A2uiAtomSurfaceFrame
        sessionId={SESSION}
        surfaceId="order_summary"
        sendAction={undefined}
        fallback={null}
      />
    )
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy())

    // A late ahead-rank update buffers its replay — a root restore of A — before initialization,
    // then a newer departing snapshot B lands.
    recordA2uiAtomFence(SESSION, [LATE_WRITE], rank(1))
    saveA2uiClientModel(SESSION, 'order_summary', { x: 'b-model' }, rank(2), generation)

    mocks.deliver?.({ method: 'ui/notifications/initialized' })

    const posted = mocks.post.mock.calls.flatMap(([result]) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mock calls type as any; the cast gives the tool result's shape.
      const toolResult = result as {
        params: { structuredContent: { messages: A2uiWireMessage[] } }
      }
      return toolResult.params.structuredContent.messages
    })
    const restores = posted.filter(
      (message) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the updateDataModel member carries a model path; the rest write none.
        (message as { updateDataModel?: { path?: string } }).updateDataModel?.path === '/'
    )
    // The effective restore is B's model: the buffered replay's stale restore-A did not land on top
    // of it, and the genuine agent write rode the rebuild.
    expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the effective restore is the updateDataModel member; only it carries a value.
      (restores.at(-1) as { updateDataModel?: { value?: unknown } } | undefined)?.updateDataModel
        ?.value
    ).toEqual({ x: 'b-model' })
    expect(posted).toContainEqual(LATE_WRITE)
  })
})
