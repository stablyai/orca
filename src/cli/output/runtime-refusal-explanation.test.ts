import { describe, expect, it } from 'vitest'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { explainRuntimeRefusal } from './runtime-refusal-explanation'

describe('explainRuntimeRefusal', () => {
  it('names the terminal for a bare pinned-tab refusal and keeps the code', () => {
    const error = new RuntimeRpcFailureError({
      id: 'req-1',
      ok: false,
      error: { code: 'terminal_tab_pinned', message: 'terminal_tab_pinned' },
      _meta: { runtimeId: 'runtime-1' }
    })

    const explained = explainRuntimeRefusal(error, 'term_1')

    const message =
      'Terminal term_1 is in a pinned tab, so Quibo did not close it. Unpin the tab in Quibo first.'
    expect(explained).toBeInstanceOf(RuntimeRpcFailureError)
    expect(explained).toMatchObject({
      code: 'terminal_tab_pinned',
      message,
      response: {
        id: 'req-1',
        ok: false,
        error: { code: 'terminal_tab_pinned', message },
        _meta: { runtimeId: 'runtime-1' }
      }
    })
  })

  it('names the terminal for a bare local refusal', () => {
    const error = new RuntimeClientError('terminal_tab_pinned', 'terminal_tab_pinned', {
      tab: 'tab-1'
    })

    const explained = explainRuntimeRefusal(error, 'term_1')

    expect(explained).not.toBeInstanceOf(RuntimeRpcFailureError)
    expect(explained).toMatchObject({
      code: 'terminal_tab_pinned',
      message:
        'Terminal term_1 is in a pinned tab, so Quibo did not close it. Unpin the tab in Quibo first.',
      data: { tab: 'tab-1' }
    })
  })

  it('leaves unmapped codes and already-readable messages unchanged', () => {
    const unmapped = new RuntimeClientError('terminal_gone', 'terminal_gone')
    const readable = new RuntimeClientError('terminal_tab_pinned', 'Tab is pinned.')

    expect(explainRuntimeRefusal(unmapped, 'term_1')).toBe(unmapped)
    expect(explainRuntimeRefusal(readable, 'term_1')).toBe(readable)
  })
})
