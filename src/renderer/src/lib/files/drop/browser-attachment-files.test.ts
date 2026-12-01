import { expect, it } from 'vitest'
import {
  browserAttachmentTokensIn,
  browserAttachmentTokensInBody
} from './browser-attachment-files'
import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'

const PREFIX = 'orca-browser-file:boundary/'
/** A token whose whole `@` reference, quotes included, is `length` characters long. */
const token = (length: number, quoted: boolean): string =>
  PREFIX + 'x'.repeat(length - PREFIX.length - (quoted ? 3 : 1))

it.each([8192, 8193, 20_000])(
  'names a browser reference of %i characters, quoted or not, wherever a send reads it',
  (length) => {
    const bare = token(length, false)
    const quoted = token(length, true)
    const text = `see @${bare} and @"${quoted}"`
    expect(browserAttachmentTokensIn({ text }).references).toEqual([bare, quoted])
    expect(browserAttachmentTokensInBody({ blocks: [{ type: 'text', text }] }).references).toEqual([
      bare,
      quoted
    ])
    // Ordinary references keep their limit: past it, the text is not read as a path to rewrite.
    expect(
      nativeChatTextAttachmentParts(text, true, () => true).filter((part) => part.path)
    ).toHaveLength(length > 8192 ? 0 : 2)
  }
)
