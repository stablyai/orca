import { describe, expect, it } from 'vitest'
import { maskStorePaths } from './bot-group-store-path-mask'

const ID = '0b5c6f0e-8e8e-4f0e-9a9a-0123456789ab'
const STORE = `agent-session-attachments/${ID}`
const mask = (words: string, known?: string[]) => maskStorePaths(words, '[image]', known)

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

  it('keeps words that touch the end of a known path, but no part of a file or folder name', () => {
    const store = `/Users/ada/Library/Application Support/orca/${STORE}`
    const sent = (words: string, name: string) => mask(words, [`${store}/${name}`])
    expect(sent(`截图在 ${store}/shot.png，请核对合计。`, 'shot.png')).toBe(
      '截图在 [image]，请核对合计。'
    )
    expect(sent(`[図](${store}/shot.png)を確認`, 'shot.png')).toBe('[図]([image])を確認')
    expect(sent(`见 ${store}/合同，终稿.png。谢谢`, '合同，终稿.png')).toBe('见 [image]。谢谢')
    expect(sent(`见 ${store}/report.pdf副本 ok`, 'report.pdf副本')).toBe('见 [image] ok')
    expect(sent(`见 ${store}/My report.pdf副本，谢谢`, 'My report.pdf副本')).toBe(
      '见 [image]，谢谢'
    )
    expect(sent(`见 ${store}/a.png，/Users/ada/notes.txt`, 'a.png')).toBe('见 [image]')
    expect(sent(`见 ${store}/a.png，%2FUsers%5cada，谢谢`, 'a.png')).toBe('见 [image]')
    expect(sent(`见 ${store}/a.png，ada lee/orca/${STORE}/b.png`, 'a.png')).toBe(
      '见 [image] [image]'
    )
    expect(mask(`见 ${store}/report.pdf副本 ok`)).toBe('见 [image] ok')
  })

  it('keeps the words between an earlier path and a known one', () => {
    const path = `/home/ada/.orca/${STORE}/a.png`
    const windows = `C:\\Users\\Ada B\\agent-session-attachments\\${ID}\\a b.png`
    const words = `see /srv/app.ts and keep the colors, then ${path} ok`
    expect(mask(words, [path])).toBe('see /srv/app.ts and keep the colors, then [image] ok')
    const history = JSON.stringify([{ text: `C:\\x.ts keep this ${windows}，ok\n${windows}` }])
    expect(JSON.parse(mask(history, [windows]))[0].text).toBe(
      'C:\\x.ts keep this [image]，ok\n[image]'
    )
    for (const folder of ['/mnt/b 2', '/Volumes/备份', '/Volumes/Backup (old)']) {
      expect(mask(`${folder}${path} ok`, [path])).toBe('[image] ok')
      expect(mask(JSON.stringify([`${folder}${path} ok`]), [path])).toBe('["[image] ok"]')
    }
    expect(mask(`saved to${windows} ok`, [windows])).toBe('saved to[image] ok')
  })

  it('keeps the lines after a path in JSON history, which still parses', () => {
    const maskedText = (text: string) => JSON.parse(mask(JSON.stringify([{ text }])))[0].text
    const windows = `C:\\notes\\agent-session-attachments\\${ID}\\new.png`
    expect(maskedText(`Saved "/Users/ada/${STORE}/a.png"\nNext`)).toBe('Saved "[image]"\nNext')
    expect(maskedText(`Saved ${windows}\r\nNext\tstep`)).toBe('Saved [image]\r\nNext\tstep')
    expect(maskedText(`Saved ${windows}\n/Users/ada/notes.txt`)).toBe('Saved [image]\n[image]')
    const next = String.raw`\u002fUsers\u005Cada\u002Fnotes.txt`
    expect(mask(`{"text":"/tmp/${STORE}/a.png，${next}"}`)).toBe('{"text":"[image]"}')
    expect(mask(`{"text":"/tmp/${STORE}/a.png\\uff0cok"}`, [`/tmp/${STORE}/a.png`])).toBe(
      '{"text":"[image]，ok"}'
    )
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
