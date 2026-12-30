import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCustomEditorHost } from './plugin-custom-editor-host'

function viewPost(payload: unknown): unknown {
  return { orca: 1, kind: 'evt', event: 'editor.viewState', payload }
}

describe('custom editor view posts', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('bounds a burst and always commits the newest view, also when the frame goes away', () => {
    vi.useFakeTimers({ now: 0 })
    const commits: (string | null)[] = []
    const host = createCustomEditorHost({
      getFrameWindow: () => null,
      getDocument: () => ({ text: '', readOnly: false }),
      onEdit: () => {},
      onViewState: (json) => commits.push(json)
    })

    for (let zoom = 1; zoom <= 500; zoom += 1) {
      host.channel.claim(viewPost(String(zoom)))
    }
    host.channel.claim(viewPost('1'.repeat(16_385)))
    expect(commits).toHaveLength(20)

    vi.advanceTimersByTime(1_000)
    expect(commits).toHaveLength(21)
    expect(commits.at(-1)).toBe('500')

    for (let zoom = 501; zoom <= 600; zoom += 1) {
      host.channel.claim(viewPost(String(zoom)))
    }
    expect(commits.at(-1)).not.toBe('600')
    host.reset()
    expect(commits.at(-1)).toBe('600')
    expect(vi.getTimerCount()).toBe(0)
  })
})
