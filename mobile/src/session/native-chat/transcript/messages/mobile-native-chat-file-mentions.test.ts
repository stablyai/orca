import { describe, expect, it } from 'vitest'
import { formatNativeChatFileReference } from '../../../../../../src/shared/native-chat/input/composer/agent-image-paste'
import { splitUserFileMentions } from './mobile-native-chat-file-mentions'

const text = (value: string) => ({ type: 'text' as const, text: value })

describe('splitUserFileMentions', () => {
  it('turns shared-document mention lines into tiles and keeps the rest of the message', () => {
    const shared = [
      'Read this and tell me whether we should cite it',
      formatNativeChatFileReference('docs/paper.pdf'),
      formatNativeChatFileReference('docs/my notes (2).md'),
      formatNativeChatFileReference('docs/config.properties'),
      formatNativeChatFileReference('docs/John"best".pdf'),
      formatNativeChatFileReference("docs/John's.pdf"),
      formatNativeChatFileReference('../docs/README')
    ].join('\n')

    expect(splitUserFileMentions([text(shared)])).toEqual({
      paths: [
        'docs/paper.pdf',
        'docs/my notes (2).md',
        'docs/config.properties',
        'docs/John"best".pdf',
        "docs/John's.pdf",
        '../docs/README'
      ],
      blocks: [text('Read this and tell me whether we should cite it')]
    })
  })

  it('drops a block that was only mentions', () => {
    expect(splitUserFileMentions([text('@docs/paper.pdf')])).toEqual({
      paths: ['docs/paper.pdf'],
      blocks: []
    })
  })

  it('leaves mentions inside a sentence and non-file mentions as text', () => {
    const blocks = [
      text('see @docs/paper.pdf first'),
      text('@someone'),
      text('@org/repo'),
      text('@docs/')
    ]
    expect(splitUserFileMentions(blocks)).toEqual({ paths: [], blocks })
  })

  it('keeps the indent of code left first once a mention above it is drawn', () => {
    expect(splitUserFileMentions([text('@docs/a.pdf\n\n    @docs/b.pdf\n')])).toEqual({
      paths: ['docs/a.pdf'],
      blocks: [text('    @docs/b.pdf')]
    })
  })

  it('leaves mention lines inside code as written', () => {
    const blocks = [text('```\n@docs/paper.pdf\n```'), text('like so:\n\n    @docs/paper.pdf')]
    expect(splitUserFileMentions(blocks)).toEqual({ paths: [], blocks })
  })
})
