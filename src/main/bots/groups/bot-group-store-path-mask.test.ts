import { describe, expect, it } from 'vitest'
import { maskStorePaths } from './bot-group-store-path-mask'

const ID = '0b5c6f0e-8e8e-4f0e-9a9a-0123456789ab'
const STORE = `agent-session-attachments/${ID}`
const mask = (words: string) => maskStorePaths(words, '[image]')

describe('masking attachment-store paths', () => {
  it('masks the whole path from its root, spaces in folder names included', () => {
    expect(mask(`Saved /Users/Alice Smith/.orca/${STORE}/shot.png ok`)).toBe('Saved [image] ok')
    expect(mask(`Saved /Users/a/.orca/${STORE}/shot.png`)).toBe('Saved [image]')
    expect(mask(`see ~/My Files/${STORE}/a.png`)).toBe('see [image]')
    expect(mask(`(~/.orca/${STORE}/a.png)`)).toBe('[image]')
    expect(
      mask(`see src/x and C:\\Users\\Al B\\AppData\\agent-session-attachments\\${ID}\\a.png done`)
    ).toBe('see src/x and [image] done')
  })

  it('keeps words that touch the end of a path, but no part of a file or folder name', () => {
    const store = `/Users/ada/Library/Application Support/orca/${STORE}`
    expect(mask(`截图在 ${store}/shot.png，请核对合计。`)).toBe('截图在 [image]，请核对合计。')
    expect(mask(`[図](${store}/shot.png)を確認`)).toBe('[図]([image])を確認')
    expect(mask(`见 ${store}/合同，终稿.png。谢谢`)).toBe('见 [image]。谢谢')
    expect(mask(`见 ${store}/a.png，/Users/ada/notes.txt`)).toBe('见 [image]')
    expect(mask(`见 ${store}/a.png，%2FUsers%5cada，谢谢`)).toBe('见 [image]')
    expect(mask(`见 ${store}/a.png，ada lee/orca/${STORE}/b.png`)).toBe('见 [image] [image]')
  })

  it('keeps the lines after a path in JSON history, which still parses', () => {
    const maskedText = (text: string) => JSON.parse(mask(JSON.stringify([{ text }])))[0].text
    const windows = `C:\\notes\\agent-session-attachments\\${ID}\\new.png`
    expect(maskedText(`Saved "/Users/ada/${STORE}/a.png"\nNext`)).toBe('Saved "[image]"\nNext')
    expect(maskedText(`Saved ${windows}\r\nNext\tstep`)).toBe('Saved [image]\r\nNext\tstep')
    expect(maskedText(`Saved ${windows}\n/Users/ada/notes.txt`)).toBe('Saved [image]\n[image]')
    const next = String.raw`\u002fUsers\u005Cada\u002Fnotes.txt`
    expect(mask(`{"text":"/tmp/${STORE}/a.png，${next}"}`)).toBe('{"text":"[image]"}')
    expect(mask(`{"text":"/tmp/${STORE}/a.png\\uff0cok"}`)).toBe('{"text":"[image]，ok"}')
  })

  it('masks each of several paths on one line, and leaves other words alone', () => {
    expect(mask(`two /Users/A B/${STORE}/a.png and /Users/C D/${STORE}/b.png`)).toBe(
      'two [image] and [image]'
    )
    expect(mask('"/Users/A B/x" and nothing else')).toBe('"/Users/A B/x" and nothing else')
  })

  it('stops at a quote or a new line', () => {
    expect(mask(`"/Users/A B" then /tmp/${STORE}/a.png`)).toBe('"/Users/A B" then [image]')
    expect(mask(`/Users/A B\nsee /x/${STORE}/a.png`)).toBe('/Users/A B\nsee [image]')
  })
})
