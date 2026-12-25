import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('reads a thematic break with spaces between its marks as a break, not a bullet', async () => {
  for (const rule of ['* * *', '- - -', '_ _ _', '---', '-  -  -  -']) {
    expect(await markdownToDocText(`Intro\n\n${rule}\n\nNext`)).toMatchObject({
      text: 'Intro\nNext',
      paragraphs: [
        { start: 0, end: 5 },
        { start: 6, end: 10 }
      ]
    })
  }
})
