// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hydrateBotPins, toggleBotPin } from './bot-pins'

const KEY = 'orca.botSidebarPins.v1'

type ToastRecord = {
  text: string
  id: string | number | undefined
  onUndo: () => void
}
type Mocks = {
  toasts: ToastRecord[]
  errors: string[]
  dismissed: (string | number | undefined)[]
}
const mocks = vi.hoisted((): Mocks => ({ toasts: [], errors: [], dismissed: [] }))
vi.mock('sonner', () => {
  const toast = (
    text: string,
    options: { id?: string | number; action: { onClick: () => void } }
  ) => {
    mocks.toasts.push({ text, id: options.id, onUndo: options.action.onClick })
  }
  const error = (text: string) => mocks.errors.push(text)
  const dismiss = (id?: string | number) => mocks.dismissed.push(id)
  return { toast: Object.assign(toast, { error, dismiss }) }
})

const readPins = (): unknown => JSON.parse(localStorage.getItem(KEY) ?? 'null')
const resetStorage = (): void => {
  hydrateBotPins()
  localStorage.clear()
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  mocks.toasts.length = mocks.errors.length = mocks.dismissed.length = 0
  resetStorage()
})

describe('toggleBotPin toast feedback', () => {
  it('pins bots, group chats and folders silently while preserving unpin Undo and dismissing stale toasts', () => {
    hydrateBotPins()
    localStorage.setItem(KEY, JSON.stringify({ keys: [], folded: true }))
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))

    toggleBotPin('local/ada', 'Ada', true)
    toggleBotPin('local/crew', 'Crew', false)
    toggleBotPin('folder:work', 'Work', false)
    expect(readPins()).toEqual({
      keys: ['local/ada', 'local/crew', 'folder:work'],
      folded: false
    })
    expect(mocks.toasts).toEqual([])
    expect(mocks.errors).toEqual([])
    expect(mocks.dismissed).toEqual(['bot-pins', 'bot-pins', 'bot-pins'])

    mocks.dismissed.length = 0
    toggleBotPin('folder:work', 'Work', false)
    expect(readPins()).toEqual({ keys: ['local/ada', 'local/crew'], folded: false })
    expect(mocks.toasts.map(({ text, id }) => ({ text, id }))).toEqual([
      { text: 'Work unpinned', id: 'bot-pins' }
    ])
    mocks.toasts[0]!.onUndo()
    expect(readPins()).toEqual({
      keys: ['local/ada', 'local/crew', 'folder:work'],
      folded: false
    })

    toggleBotPin('local/crew', 'Crew', false)
    toggleBotPin('local/crew', 'Crew', false)
    expect(readPins()).toEqual({
      keys: ['local/ada', 'folder:work', 'local/crew'],
      folded: false
    })
    expect(mocks.toasts.map(({ text }) => text)).toEqual(['Work unpinned', 'Crew unpinned'])
    expect(mocks.dismissed).toEqual(['bot-pins'])
  })

  it('keeps save failure errors without firing success toasts or dismissing errors', () => {
    hydrateBotPins()
    vi.stubGlobal('localStorage', {
      getItem: () => '{"keys":["local/ada"],"folded":false}',
      setItem: () => {
        throw new Error('quota exceeded')
      }
    })

    toggleBotPin('folder:work', 'Work', false)
    toggleBotPin('local/crew', 'Crew', false)
    expect(mocks.errors).toEqual([
      'Could not save pins on this device.',
      'Could not save pins on this device.'
    ])
    expect(mocks.toasts).toEqual([])
    expect(mocks.dismissed).toEqual([])
  })
})
