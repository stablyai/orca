import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { buildSnapshot } from '../snapshots/snapshot-engine'
import type { AXNode } from '../snapshots/snapshot-ax-tree-walk'
import type { CdpCommandSender } from '../debugger/cdp-command-sender'
import type { CdpDebuggerLifecycle } from '../debugger/cdp-debugger-lifecycle'
import { CdpBridgeState } from './cdp-bridge-state'
import { CdpNavigationOperations } from './cdp-navigation-operations'
import { CdpRefResolution } from './cdp-ref-resolution'
import type { CdpTabState } from './cdp-tab-state'

vi.mock('electron', () => ({ webContents: { fromId: vi.fn() } }))

type Control = {
  role: string
  name: string
  backendDOMNodeId: number
  ignored?: boolean
  children?: Control[]
}
// Controls per frame; '' is the main frame, any other key is an iframe session id.
type Frames = Record<string, Control[]>

function axTree(controls: Control[]): AXNode[] {
  const nodes: AXNode[] = [{ nodeId: 'root', role: { type: 'role', value: 'RootWebArea' } }]
  const add = (list: Control[]): string[] =>
    list.map((control) => {
      const nodeId = `n${nodes.length}`
      const node: AXNode = {
        nodeId,
        backendDOMNodeId: control.backendDOMNodeId,
        ignored: control.ignored,
        role: { type: 'role', value: control.role },
        name: { type: 'computedString', value: control.name }
      }
      nodes.push(node)
      node.childIds = add(control.children ?? [])
      return nodeId
    })
  nodes[0].childIds = add(controls)
  return nodes
}

function allIds(controls: Control[]): number[] {
  return controls.flatMap((c) => [c.backendDOMNodeId, ...allIds(c.children ?? [])])
}

function senderFor(controls: Control[] = []): CdpCommandSender {
  const nodes = axTree(controls)
  const liveIds = new Set(allIds(controls))
  return async (method, params) => {
    if (method === 'Accessibility.getFullAXTree') {
      return { nodes }
    }
    if (method === 'DOM.describeNode') {
      const backendNodeId = params?.backendNodeId
      if (typeof backendNodeId === 'number' && liveIds.has(backendNodeId)) {
        return { node: {} }
      }
      throw new Error('No node with given id found')
    }
    if (method === 'Runtime.evaluate') {
      return { result: { value: '[]' } }
    }
    if (method === 'Page.getNavigationHistory') {
      return { entries: [{ id: 1, url: 'https://example.test/' }], currentIndex: 0 }
    }
    return {}
  }
}

async function resolveAfterChange(snapshot: Frames, live: Frames, ref: string): Promise<number> {
  const tabState = new Map<string, CdpTabState>()
  const bridgeState = new CdpBridgeState({
    getActiveWebContentsId: () => 1,
    setActiveWebContentsId: () => {},
    getRegisteredTabs: () => new Map([['tab', 1]]),
    getTabIdForWebContentsId: () => 'tab',
    tabState,
    commandQueues: new Map(),
    processingQueues: new Set()
  })
  const iframeIds = Object.keys(snapshot).filter(Boolean)
  bridgeState.getOrCreateTabState('tab').snapshotResult = await buildSnapshot(
    senderFor(snapshot['']),
    new Map(iframeIds.map((id) => [`frame-${id}`, id])),
    (sessionId) => senderFor(snapshot[sessionId])
  )
  const resolution = new CdpRefResolution(
    bridgeState,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ref resolution only calls makeCdpSender.
    {
      makeCdpSender: (_guest: WebContents, sessionId?: string) => senderFor(live[sessionId ?? ''])
    } as CdpDebuggerLifecycle,
    new CdpNavigationOperations()
  )
  const entry = await resolution.resolveRef(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveRef only reads the guest id.
    { id: 1 } as WebContents,
    senderFor(live['']),
    ref
  )
  return entry.backendDOMNodeId
}

// AX roles whose refs recover only when uniquely named in their frame.
const UNIQUE_ONLY_ROLES = [
  'textbox',
  'searchbox',
  'spinbutton',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem'
]

const STALE = { code: 'browser_stale_ref' }

describe('CdpRefResolution stale-ref recovery', () => {
  it.each(UNIQUE_ONLY_ROLES)('recovers a re-rendered uniquely named %s', async (role) => {
    const email = (id: number): Control => ({ role, name: 'Email', backendDOMNodeId: id })
    expect(await resolveAfterChange({ '': [email(10)] }, { '': [email(11)] }, '@e1')).toBe(11)
  })

  it('fails closed when a duplicate text input list shifts to other rows', async () => {
    const before = {
      '': [
        { role: 'textbox', name: 'Field', backendDOMNodeId: 10 },
        { role: 'textbox', name: 'Field', backendDOMNodeId: 20 }
      ]
    }
    // Row 1 scrolled out, row 2 re-rendered and row 3 scrolled in.
    const after = {
      '': [
        { role: 'textbox', name: 'Field', backendDOMNodeId: 21 },
        { role: 'textbox', name: 'Field', backendDOMNodeId: 30 }
      ]
    }
    await expect(resolveAfterChange(before, after, '@e1')).rejects.toMatchObject(STALE)
    // Only one same-named control is left, but the ref was a duplicate at snapshot time.
    await expect(resolveAfterChange(before, { '': [after[''][1]] }, '@e1')).rejects.toMatchObject(
      STALE
    )
  })

  it('fails closed when a uniquely named input gains a same-named sibling', async () => {
    const field = { role: 'textbox', name: 'Field', backendDOMNodeId: 10 }
    const live = [
      { ...field, backendDOMNodeId: 30 },
      { ...field, backendDOMNodeId: 11 }
    ]
    await expect(resolveAfterChange({ '': [field] }, { '': live }, '@e1')).rejects.toMatchObject(
      STALE
    )
  })

  it.each([
    { role: 'textbox', iframeIds: [50] },
    { role: 'button', iframeIds: [50, 60] }
  ])(
    'resolves same-named $role refs by the count within their own frame',
    async ({ role, iframeIds }) => {
      const close = (id: number): Control => ({ role, name: 'Close', backendDOMNodeId: id })
      const before = { '': [close(10)], 'iframe-session': iframeIds.map((id) => close(id)) }
      const after = { '': [close(11)], 'iframe-session': iframeIds.map((id) => close(id + 1)) }
      expect(await resolveAfterChange(before, after, '@e1')).toBe(11)
      expect(await resolveAfterChange(before, after, '@e2')).toBe(51)
    }
  )

  // The snapshot does not enter heading content or a named control's children.
  const hiddenDuplicates: { label: string; unreffed: (id: number) => Control[] }[] = [
    {
      label: 'text input under a heading',
      unreffed: (id) => [
        { role: 'textbox', name: 'Email', backendDOMNodeId: id },
        {
          role: 'heading',
          name: 'Email',
          backendDOMNodeId: id + 100,
          children: [{ role: 'textbox', name: 'Email', backendDOMNodeId: id + 200 }]
        }
      ]
    },
    {
      label: 'tree item nested in a named tree item',
      unreffed: (id) => [
        { role: 'treeitem', name: 'Email', backendDOMNodeId: id },
        {
          role: 'treeitem',
          name: 'Inbox',
          backendDOMNodeId: id + 100,
          children: [{ role: 'treeitem', name: 'Email', backendDOMNodeId: id + 200 }]
        }
      ]
    }
  ]

  it.each(hiddenDuplicates)(
    'recovers a unique ref beside a same-named $label the snapshot did not ref',
    async ({ unreffed }) => {
      expect(await resolveAfterChange({ '': unreffed(10) }, { '': unreffed(11) }, '@e1')).toBe(11)
    }
  )

  it.each(hiddenDuplicates)(
    'fails closed when a unique ref is removed and only a same-named $label is left',
    async ({ unreffed }) => {
      const [, container] = unreffed(11)
      await expect(
        resolveAfterChange({ '': unreffed(10) }, { '': [container] }, '@e1')
      ).rejects.toMatchObject(STALE)
    }
  )

  it('rebinds a button by ordinal, then to the first live match', async () => {
    const submit = (id: number): Control => ({
      role: 'button',
      name: 'Submit',
      backendDOMNodeId: id
    })
    expect(
      await resolveAfterChange(
        { '': [submit(10), submit(20)] },
        { '': [submit(11), submit(21)] },
        '@e2'
      )
    ).toBe(21)
    // A same-named button was appended after the re-render.
    expect(
      await resolveAfterChange({ '': [submit(10)] }, { '': [submit(11), submit(30)] }, '@e1')
    ).toBe(11)
    // The ordinal no longer exists, so the first live match is used.
    expect(
      await resolveAfterChange({ '': [submit(10), submit(20)] }, { '': [submit(21)] }, '@e2')
    ).toBe(21)
  })

  it('skips ignored same-named buttons, as the snapshot does', async () => {
    const submit = (id: number, ignored?: boolean): Control => ({
      role: 'button',
      name: 'Submit',
      backendDOMNodeId: id,
      ignored
    })
    // An aria-hidden duplicate rendered ahead of the live button.
    expect(
      await resolveAfterChange({ '': [submit(10)] }, { '': [submit(15, true), submit(11)] }, '@e1')
    ).toBe(11)
  })
})
