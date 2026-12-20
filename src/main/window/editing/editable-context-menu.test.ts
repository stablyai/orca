import { describe, expect, it } from 'vitest'
import {
  buildEditableContextMenuTemplate,
  type EditableContextMenuParams
} from './editable-context-menu'

function makeParams(overrides: Partial<EditableContextMenuParams> = {}): EditableContextMenuParams {
  return {
    dictionarySuggestions: [],
    formControlType: 'none',
    hasImageContents: false,
    isEditable: true,
    mediaType: 'none',
    misspelledWord: '',
    x: 42,
    y: 84,
    ...overrides
  }
}

function makeWebContents() {
  const copiedPoints: { x: number; y: number }[] = []
  return {
    copiedPoints,
    webContents: {
      copyImageAt: (x: number, y: number) => {
        copiedPoints.push({ x, y })
      },
      replaceMisspelling: () => {},
      send: () => {},
      session: {
        addWordToSpellCheckerDictionary: () => true
      }
    }
  }
}

function triggerMenuClick(item: Electron.MenuItemConstructorOptions | undefined): void {
  if (typeof item?.click === 'function') {
    Reflect.apply(item.click, undefined, [])
  }
}

describe('buildEditableContextMenuTemplate copy image', () => {
  it('offers Copy Image at the top for editable rich-markdown images and copies at click coordinates', () => {
    const { webContents, copiedPoints } = makeWebContents()
    const template = buildEditableContextMenuTemplate(
      makeParams({ isEditable: true, mediaType: 'image', hasImageContents: true, x: 120, y: 240 }),
      webContents
    )

    expect(template[0]?.label).toBe('Copy Image')
    expect(template[1]?.type).toBe('separator')
    triggerMenuClick(template[0])
    expect(copiedPoints).toEqual([{ x: 120, y: 240 }])
  })

  it('offers only Copy Image for read-only rich-markdown images when marked, and stays empty otherwise', () => {
    const { webContents, copiedPoints } = makeWebContents()
    const params = makeParams({
      isEditable: false,
      mediaType: 'image',
      hasImageContents: true,
      x: 15,
      y: 30
    })

    expect(buildEditableContextMenuTemplate(params, webContents)).toEqual([])

    const marked = buildEditableContextMenuTemplate(params, webContents, {
      richMarkdownImage: true
    })
    expect(marked).toHaveLength(1)
    expect(marked[0]?.label).toBe('Copy Image')
    triggerMenuClick(marked[0])
    expect(copiedPoints).toEqual([{ x: 15, y: 30 }])
  })

  it('omits Copy Image when the image failed to load or on plain-text surfaces', () => {
    const { webContents } = makeWebContents()

    const brokenEditable = buildEditableContextMenuTemplate(
      makeParams({ isEditable: true, mediaType: 'image', hasImageContents: false }),
      webContents
    )
    expect(brokenEditable.some((item) => item.label === 'Copy Image')).toBe(false)

    const brokenReadOnly = buildEditableContextMenuTemplate(
      makeParams({ isEditable: false, mediaType: 'image', hasImageContents: false }),
      webContents,
      { richMarkdownImage: true }
    )
    expect(brokenReadOnly).toEqual([])

    const plainText = buildEditableContextMenuTemplate(
      makeParams({ isEditable: true, mediaType: 'image', hasImageContents: true }),
      webContents,
      { plainText: true }
    )
    expect(plainText.some((item) => item.label === 'Copy Image')).toBe(false)
  })
})
