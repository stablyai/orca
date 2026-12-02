import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatComposerNotices } from './NativeChatComposerNotices'
import { structuredSessionNotices } from '../../messages/notices/native-chat-structured-session-notices'
import { nativeChatUnreadableAttachmentsNotice } from '../../attachments/intake/native-chat-attachment-notices'

// Seeded browser tokens only: no real files, accounts or hosts.
const token = (name: string): string => `orca-browser-file:seeded-${name.length}/${name}`
const longName = (stem: string): string =>
  `${`${stem}-${'quarterly-planning-notes-'.repeat(4)}`.slice(0, 76)}.pdf`
const pasted = 'orca-paste-1795900000000-0f4b6a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b.png'

function unreadableNotice(
  dead: { images: readonly string[]; references: readonly string[] },
  width: number
) {
  return defineFixture({
    width,
    render: () => (
      <div className="native-chat-appearance p-4">
        <NativeChatComposerNotices
          notices={structuredSessionNotices({
            launch: { lifecycle: null, failure: null, retry: () => {} },
            agentLabel: 'Codex',
            sessionError: nativeChatUnreadableAttachmentsNotice({
              images: dead.images.map(token),
              references: dead.references.map(token)
            }),
            composerError: null
          })}
        />
      </div>
    )
  })
}

/** "Couldn't attach 2 images.": the chips name them. */
export const fileImagesOnly = unreadableNotice({ images: ['a.png', 'd.png'], references: [] }, 360)
/** "Pasted image not kept. Remove it." */
export const pastedImageOnly = unreadableNotice({ images: [pasted], references: [] }, 360)
/** "Remove b.pdf and attach again.": references alone, with their action; the failed image keeps its chip. */
export const referenceWithImage = unreadableNotice(
  { images: ['a.png'], references: ['b.pdf'] },
  360
)
/** One 80-character name at the narrowest composer: the name loses its middle, the action stays whole. */
export const longReferenceNarrow = unreadableNotice(
  { images: [], references: [longName('alpha')] },
  360
)
/** Three 80-character names: counted, "Remove 3 files and attach again." */
export const threeLongReferencesNarrow = unreadableNotice(
  { images: [], references: [longName('alpha'), longName('bravo'), longName('charlie')] },
  360
)
export const threeLongReferencesMid = unreadableNotice(
  { images: [], references: [longName('alpha'), longName('bravo'), longName('charlie')] },
  500
)
