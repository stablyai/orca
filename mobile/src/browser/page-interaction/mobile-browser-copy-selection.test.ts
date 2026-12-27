import { describe, expect, it } from 'vitest'
import { startClipboardAction } from './browser-clipboard-action'
import { copySelectionOutcome, deliverCopySelectionOutcome } from './mobile-browser-copy-selection'

const reply = (text: string, tooLarge = false) => ({ text, tooLarge, forwardKeypress: false })

describe('copySelectionOutcome', () => {
  it('copies the selected text', () => {
    expect(copySelectionOutcome(reply('hello'))).toEqual({ kind: 'copy', text: 'hello' })
  })

  it('never copies when the host says the selection was too large', () => {
    expect(copySelectionOutcome(reply('', true))).toEqual({ kind: 'tooLarge' })
  })

  it('reports an empty selection only when the host read the page successfully', () => {
    expect(copySelectionOutcome(reply(''))).toEqual({ kind: 'empty' })
  })

  it('reports an unreadable selection, such as one in a frame the host could not reach, as a failure', () => {
    expect(copySelectionOutcome({ text: '', tooLarge: false, forwardKeypress: true })).toEqual({
      kind: 'unreadable'
    })
  })
})

describe('deliverCopySelectionOutcome', () => {
  const setup = (live: { value: boolean }) => {
    const written: string[] = []
    const notices: string[] = []
    return {
      written,
      notices,
      deps: {
        isCurrent: () => live.value,
        writeText: async (text: string) => {
          written.push(text)
        },
        notify: (notice: string) => {
          notices.push(notice)
        }
      }
    }
  }

  it('writes the text and confirms while the pane is live', async () => {
    const t = setup({ value: true })
    await deliverCopySelectionOutcome({ kind: 'copy', text: 'hello' }, t.deps)
    expect(t.written).toEqual(['hello'])
    expect(t.notices).toEqual(['copied'])
  })

  it('does not touch the clipboard or announce anything when the pane is already gone', async () => {
    const t = setup({ value: false })
    await deliverCopySelectionOutcome({ kind: 'copy', text: 'late' }, t.deps)
    await deliverCopySelectionOutcome({ kind: 'empty' }, t.deps)
    expect(t.written).toEqual([])
    expect(t.notices).toEqual([])
  })

  it('does not confirm a copy whose pane went away while the write was pending', async () => {
    const live = { value: true }
    const t = setup(live)
    t.deps.writeText = async (text) => {
      t.written.push(text)
      live.value = false
    }
    await deliverCopySelectionOutcome({ kind: 'copy', text: 'x' }, t.deps)
    expect(t.notices).toEqual([])
  })

  it('lets a newer clipboard action, such as Copy link, win over a slow selection reply', async () => {
    const isLatest = startClipboardAction()
    const t = setup({ value: true })
    t.deps.isCurrent = () => isLatest()
    startClipboardAction()
    await deliverCopySelectionOutcome({ kind: 'copy', text: 'stale' }, t.deps)
    expect(t.written).toEqual([])
    expect(t.notices).toEqual([])
  })

  it('does not confirm a copy that a newer action overtook while its write was pending', async () => {
    const isLatest = startClipboardAction()
    const t = setup({ value: true })
    t.deps.isCurrent = () => isLatest()
    t.deps.writeText = async (text) => {
      t.written.push(text)
      startClipboardAction()
    }
    await deliverCopySelectionOutcome({ kind: 'copy', text: 'x' }, t.deps)
    expect(t.notices).toEqual([])
  })
})
