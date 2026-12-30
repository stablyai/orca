import { describe, expect, it, vi } from 'vitest'
import {
  createAgentStatusExtensionHarness,
  type AgentStatusExtensionHarness
} from './agent-status-extension-test-harness'

function postedPayloads(harness: AgentStatusExtensionHarness): Record<string, unknown>[] {
  return harness.fetchMock.mock.calls.map((call) => {
    const body: { payload: Record<string, unknown> } = JSON.parse(String(call[1]?.body))
    return body.payload
  })
}

function piEditor() {
  let text = ''
  let lastRead: string | undefined
  const listeners = new Set<(data: string) => { consume?: boolean } | undefined>()
  return {
    ui: {
      getEditorText: () => (lastRead = text),
      onTerminalInput: (handler: (data: string) => { consume?: boolean } | undefined) => {
        listeners.add(handler)
        return () => listeners.delete(handler)
      }
    },
    lastRead: () => lastRead,
    // Pi calls input listeners before the editor applies the key.
    type(next: string) {
      listeners.forEach((listener) => listener('x'))
      text = next
    },
    // An extension's setEditorText changes the box without a key.
    set(next: string) {
      text = next
    }
  }
}

function lastDraftReport(harness: AgentStatusExtensionHarness): unknown {
  return postedPayloads(harness).findLast((payload) => 'composer_draft' in payload)?.composer_draft
}

describe('Pi composer draft reporting', () => {
  it('resends a draft report that Orca did not receive', async () => {
    let calls = 0
    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      fetchImpl: async () => {
        calls += 1
        if (calls === 2) {
          throw new Error('hook server restarting')
        }
        return { ok: true }
      }
    })
    const editor = piEditor()
    await harness.callHook('session_start', { reason: 'startup' }, { ui: editor.ui })
    await vi.waitFor(() => expect(harness.fetchMock).toHaveBeenCalledTimes(1))

    editor.type('h')
    await vi.waitFor(() => expect(harness.fetchMock).toHaveBeenCalledTimes(3), { timeout: 2000 })
    expect(postedPayloads(harness)[2]).toMatchObject({
      hook_event_name: 'composer_draft',
      composer_draft: true
    })
  })

  it('reports a draft typed again while the empty-box report is in flight', async () => {
    const emptyReport: { release?: () => void } = {}
    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      fetchImpl: async (_url, init) => {
        const body = String(init?.body)
        const isEmptyReport =
          body.includes('"hook_event_name":"composer_draft"') &&
          body.includes('"composer_draft":false')
        if (isEmptyReport && !emptyReport.release) {
          await new Promise<void>((resolve) => {
            emptyReport.release = resolve
          })
        }
        return { ok: true }
      }
    })
    const editor = piEditor()
    await harness.callHook('session_start', { reason: 'startup' }, { ui: editor.ui })
    editor.type('h')
    await vi.waitFor(() => expect(lastDraftReport(harness)).toBe(true))

    editor.type('')
    await vi.waitFor(() => expect(emptyReport.release).toBeDefined())
    // Typed while Orca has not yet received the empty box.
    editor.type('again')
    await vi.waitFor(() => expect(editor.lastRead()).toBe('again'))
    emptyReport.release?.()
    await vi.waitFor(() => expect(lastDraftReport(harness)).toBe(true))
  })

  it('keeps the submitted prompt when the turn starts while a draft report is in flight', async () => {
    const draftReport: { release?: () => void } = {}
    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      fetchImpl: async (_url, init) => {
        const isDraftReport = String(init?.body).includes('"hook_event_name":"composer_draft"')
        if (isDraftReport && !draftReport.release) {
          await new Promise<void>((resolve) => {
            draftReport.release = resolve
          })
        }
        return { ok: true, headers: new Headers({ 'x-orca-tool-hooks': '0' }) }
      }
    })
    const editor = piEditor()
    await harness.callHook('session_start', { reason: 'startup' }, { ui: editor.ui })
    editor.type('fix the bug')
    await vi.waitFor(() => expect(draftReport.release).toBeDefined())

    editor.set('')
    await harness.callHook('before_agent_start', { prompt: 'fix the bug' })
    await harness.callHook('agent_start')
    draftReport.release?.()
    await vi.waitFor(() =>
      expect(postedPayloads(harness).slice(-2)).toMatchObject([
        { hook_event_name: 'before_agent_start', prompt: 'fix the bug', composer_draft: false },
        { hook_event_name: 'agent_start', composer_draft: false }
      ])
    )
  })

  it('reports a subagent that ends while a draft report is queued', async () => {
    const heldPost: { release?: () => void } = {}
    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      fetchImpl: async (_url, init) => {
        if (String(init?.body).includes('"subagents"') && !heldPost.release) {
          await new Promise<void>((resolve) => {
            heldPost.release = resolve
          })
        }
        return { ok: true }
      }
    })
    const editor = piEditor()
    const lifecycle = (status: string) =>
      harness.emitPiEvent('task:subagent:lifecycle', { id: 'child', status })
    await harness.callHook('session_start', { reason: 'startup' }, { ui: editor.ui })
    await harness.callHook('agent_start')
    lifecycle('started')
    await vi.waitFor(() => expect(heldPost.release).toBeDefined())
    editor.type('h')
    await vi.waitFor(() => expect(editor.lastRead()).toBe('h'))

    lifecycle('completed')
    heldPost.release?.()
    await vi.waitFor(() =>
      expect(postedPayloads(harness).at(-1)).toMatchObject({
        hook_event_name: 'subagents_update',
        composer_draft: true
      })
    )
  })

  it('resends a completion Orca did not receive when the user types /reload', async () => {
    let orcaDown = false
    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      fetchImpl: async () => {
        if (orcaDown) {
          throw new Error('Orca is down')
        }
        return { ok: true }
      }
    })
    const completions = () =>
      postedPayloads(harness).filter((payload) => payload.hook_event_name === 'agent_end')
    const editor = piEditor()
    await harness.callHook('session_start', { reason: 'startup' }, { ui: editor.ui })
    await harness.callHook('agent_start')
    await vi.waitFor(() => expect(harness.fetchMock).toHaveBeenCalled())
    orcaDown = true
    await harness.callHook('agent_end', { messages: [] })
    await vi.waitFor(() => expect(completions()).toHaveLength(1))

    orcaDown = false
    editor.type('/reload')
    await vi.waitFor(() => expect(lastDraftReport(harness)).toBe(true))
    editor.set('')
    await harness.reloadPi()
    await harness.callHook('session_start', { reason: 'reload' }, { ui: editor.ui })
    await vi.waitFor(() => expect(completions()).toHaveLength(2))
  })

  it('reports a draft cleared during /reload', async () => {
    const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
    const editor = piEditor()
    await harness.callHook('session_start', { reason: 'startup' }, { ui: editor.ui })
    editor.type('h')
    await vi.waitFor(() => expect(lastDraftReport(harness)).toBe(true))

    await harness.reloadPi()
    editor.set('')
    await harness.callHook('session_start', { reason: 'reload' }, { ui: editor.ui })
    await vi.waitFor(() => expect(lastDraftReport(harness)).toBe(false))
  })
})
