// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import {
  holdBrowserAttachmentFiles,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import type { NativeChatComposerImageAttachment } from '../chips/native-chat-image-attachment'
import {
  nativeChatComposerSendRefusal,
  nativeChatUnreadableAttachmentsNotice
} from './native-chat-attachment-notices'
import { nativeChatNoticeFileParts } from '../../composer/controls/native-chat-notice-file-names'

const keyOnly: Translate = (key) => key
const token = (name: string): string => `orca-browser-file:notice-${name.length}/${name}`
const PASTE = 'orca-paste-1795900000000-0f4b6a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b.png'

const COMMAND_REFUSAL = 'components.native-chat.composer.commandAttachmentsUnsupported'

it('refuses a command carrying a browser file or an image with the remove-only line, never a reattach', () => {
  const [readable] = holdBrowserAttachmentFiles([new File(['bytes'], 'notes.pdf')])
  const unavailable = { id: 'gone', path: '', unavailableName: 'shot.png' }
  const refusal = (
    hostCommand: boolean,
    text: string,
    attachments: NativeChatComposerImageAttachment[] = []
  ) => nativeChatComposerSendRefusal({ hostCommand, text, attachments }, keyOnly)
  try {
    expect(refusal(true, `/goal finish @${readable}`)).toBe(COMMAND_REFUSAL)
    expect(refusal(true, `/goal finish @"${readable}"`)).toBe(COMMAND_REFUSAL)
    // Past the path-length limit a reference is still a browser file, so still refused.
    expect(refusal(true, `/goal finish @${readable}${'x'.repeat(9000)}`)).toBe(COMMAND_REFUSAL)
    // An unavailable image with a command: the command's refusal, not the image's "attach it again".
    expect(refusal(true, '/goal finish', [unavailable])).toBe(COMMAND_REFUSAL)
    expect(refusal(false, 'see the shot', [unavailable])).toBe(
      'components.native-chat.composer.imageUnavailableToSend'
    )
    expect(refusal(true, '/goal finish the plan')).toBeNull()
  } finally {
    releaseBrowserAttachmentFiles([readable])
  }
})

it.each([
  ['one reference', { images: [], references: [token('b.pdf')] }],
  ['two references', { images: [], references: [token('b.pdf'), token('c.pdf')] }],
  ['one image', { images: [token('a.png')], references: [] }],
  ['two images', { images: [token('a.png'), token('d.png')], references: [] }],
  ['paste', { images: [token(PASTE)], references: [] }],
  ['empty', { images: [], references: [] }]
])('words the %s notice with the translator it is given', (_, dead) => {
  const marked: Translate = (key) => `<${key}>`
  expect(nativeChatUnreadableAttachmentsNotice(dead, marked)).toMatch(
    /^<components\.native-chat\.composer\.[A-Za-z]+>$/
  )
})

it('shortens only the name slot, even when the name is one of the words around it', () => {
  const removeAgain: Translate = (_key, _fallback, options) =>
    `Remove ${String(options?.file)} and attach again.`
  const text = nativeChatUnreadableAttachmentsNotice(
    { images: [], references: [token('Remove')] },
    removeAgain
  )
  expect(nativeChatNoticeFileParts(text)).toEqual({
    before: 'Remove ',
    name: 'Remove',
    after: ' and attach again.'
  })
  // A translation that drops the name has no slot to shorten: the row shows it whole.
  const nameless: Translate = () => 'Remove the file and attach again.'
  const plain = nativeChatUnreadableAttachmentsNotice(
    { images: [], references: [token('x.pdf')] },
    nameless
  )
  expect(nativeChatNoticeFileParts(plain)).toBeUndefined()
})
