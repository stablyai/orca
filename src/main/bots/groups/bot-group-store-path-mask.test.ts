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

  it('masks the whole path when it touches the words before it, and keeps those words', () => {
    const path = `/Users/ada/Library/Application Support/orca/${STORE}/shot.png`
    expect(mask(`我把截图存到了${path} ok`)).toBe('我把截图存到了[image] ok')
    expect(mask(`path:${path} ok`)).toBe('path:[image] ok')
    expect(mask(`和/或 看/home/bob/a.txt 存到了${path} ok`)).toBe(
      '和/或 看/home/bob/a.txt 存到了[image] ok'
    )
    expect(mask(JSON.stringify(`Saved:\n${path} ok`))).toBe('"Saved:\\n[image] ok"')
    expect(mask(`「C:\\Users\\艾达 B\\AppData\\agent-session-attachments\\${ID}\\a.png ok`)).toBe(
      '「[image] ok'
    )
  })

  it('keeps an earlier web address or unrelated path, but never starts inside a path', () => {
    const keep = 'Keep the colors unchanged.'
    for (const url of [
      'https://example.com/home/help',
      'https://example.com/a/-/blob/main/x',
      'https://e.com/login?next=/home/a/b'
    ]) {
      expect(mask(`ref:${url} ${keep} relative/${STORE}/a.png ok`)).toBe(
        `ref:${url} ${keep} [image] ok`
      )
    }
    expect(mask(`见@/components/x Keep. relative/${STORE}/a.png ok`)).toBe(
      '见@/components/x Keep. [image] ok'
    )
    expect(mask(`ref:/home/bob/notes.txt ${keep} file:/opt/My Files/${STORE}/a.png ok`)).toBe(
      `ref:/home/bob/notes.txt ${keep} file:[image] ok`
    )
    expect(mask(`path:/Users/ada/我的 文件/docs/My Files/${STORE}/a.png ok`)).toBe(
      'path:[image] ok'
    )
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
