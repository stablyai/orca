import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_EXTENSION_UI_CHARS,
  MAX_EXTENSION_UI_DIALOGS
} from '../provider-relay-pending-line-gate'
import { ProviderRelayPendingRequests } from '../provider-relay-pending-requests'

// #47828: while an ACP prompt is unanswered, tool output quoting "result" must not be parsed on
// the terminal daemon; only lines naming an id can answer a request.
function parsesWhilePrompting(lines: number): number {
  const pending = new ProviderRelayPendingRequests()
  pending.kept.configure({
    answers: ['session/new'],
    lines: ['"sessionUpdate":"config_option_update"'],
    outstanding: ['session/prompt']
  })
  pending.observeClientData(`${JSON.stringify({ id: 7, method: 'session/prompt', params: {} })}\n`)
  const output = JSON.stringify({
    method: 'session/update',
    params: {
      update: { sessionUpdate: 'tool_call_update', rawOutput: [{ result: 'x'.repeat(4096) }] }
    }
  })
  const parse = vi.spyOn(JSON, 'parse')
  for (let seq = 1; seq <= lines; seq += 1) {
    pending.observeAgentLine({ seq, line: output })
  }
  // The envelope scan parses short tokens itself; only a whole-line parse is the cost.
  const parsed = parse.mock.calls.filter(([text]) => text === output).length
  parse.mockRestore()
  return parsed
}

describe('provider relay pending requests while prompting', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('parses no tool output that only quotes an answer key', () => {
    expect(parsesWhilePrompting(100)).toBe(0)
    expect(parsesWhilePrompting(1000)).toBe(0)
  })

  it('re-parses no held request when the app lets go and no fixed reply can match', () => {
    for (const held of [10, 100]) {
      const pending = new ProviderRelayPendingRequests()
      pending.kept.configure({ answers: [], lines: [], outstanding: ['session/prompt'] })
      pending.toAgent = () => true
      for (let id = 1; id <= held; id += 1) {
        const request = {
          id,
          method: 'session/request_permission',
          params: { x: 'y'.repeat(1024) }
        }
        pending.observeAgentLine({ seq: id, line: JSON.stringify(request) })
      }
      const parse = vi.spyOn(JSON, 'parse')
      for (let release = 0; release < 10; release += 1) {
        pending.answerHeld()
      }
      expect(parse).not.toHaveBeenCalled()
      parse.mockRestore()
      expect(pending.size).toBe(held)
    }
  })

  it('parses no Pi decoration frames or agent_end lines while no Pi dialog is held', () => {
    const pending = new ProviderRelayPendingRequests()
    const statusLine = JSON.stringify({
      type: 'extension_ui_request',
      id: 'dec-1',
      method: 'setStatus',
      statusKey: 'orca-subagents',
      statusText: 'running'
    })
    const agentEndLine = JSON.stringify({
      type: 'agent_end',
      messages: [{ role: 'assistant', content: 'x'.repeat(4096) }]
    })
    const parse = vi.spyOn(JSON, 'parse')
    for (let seq = 1; seq <= 200; seq += 1) {
      pending.observeAgentLine({ seq: seq * 2 - 1, line: statusLine })
      pending.observeAgentLine({ seq: seq * 2, line: agentEndLine })
    }
    const fullParses = parse.mock.calls.filter(
      ([text]) => text === statusLine || text === agentEndLine
    ).length
    expect(fullParses).toBe(0)
    expect(pending.size).toBe(0)
    parse.mockRestore()
  })

  it('evicts held Pi dialogs in one dialog-only pass without scanning non-dialog requests', () => {
    const pending = new ProviderRelayPendingRequests()
    let seq = 1
    for (let i = 0; i < 191; i += 1) {
      pending.observeAgentLine({
        seq: seq++,
        line: JSON.stringify({ id: `rpc-${i}`, method: 'session/request_permission', params: {} })
      })
    }
    for (let i = 0; i < MAX_EXTENSION_UI_DIALOGS; i += 1) {
      pending.observeAgentLine({
        seq: seq++,
        line: JSON.stringify({
          type: 'extension_ui_request',
          id: `dlg-${i}`,
          method: 'confirm',
          title: 'T',
          message: 'a'.repeat(1024)
        })
      })
    }
    const keysSpy = vi.spyOn(Map.prototype, 'keys')
    const setIterSpy = vi.spyOn(Set.prototype, Symbol.iterator)
    const big = JSON.stringify({
      type: 'extension_ui_request',
      id: 'dlg-big',
      method: 'confirm',
      title: 'Big',
      message: 'b'.repeat(MAX_EXTENSION_UI_CHARS - 256)
    })
    pending.observeAgentLine({ seq: seq++, line: big })
    // Never iterates the shared pending map; walks the dialog Set once to evict all 64 older dialogs.
    expect(keysSpy).not.toHaveBeenCalled()
    expect(setIterSpy).toHaveBeenCalledTimes(1)
    expect(pending.size).toBe(192)
    expect(pending.full).toBe(false)
    keysSpy.mockRestore()
    setIterSpy.mockRestore()
  })
})
