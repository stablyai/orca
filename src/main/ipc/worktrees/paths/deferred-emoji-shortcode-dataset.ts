import { resolve } from 'node:path'
import { installSiblingRequire } from '../../../../shared/runtime/install-sibling-require'
import type { EmojiShortcodeDataset } from '../../../../shared/text/emoji-shortcode-catalog'

// Defer the 166KB catalog; packaged require resolves the builder-copied file in Resources/node_modules outside app.asar.
const requireFromMain = installSiblingRequire(__filename)

const DEV_VENDORED_CANDIDATES = [
  '../../../../shared/text/emojibase-en-shortcodes.json',
  '../../src/shared/text/emojibase-en-shortcodes.json',
  '../../../src/shared/text/emojibase-en-shortcodes.json'
] as const

export function requireEmojiShortcodeDataset(): EmojiShortcodeDataset {
  try {
    return requireFromMain('emojibase-data/en/shortcodes/emojibase.json') as EmojiShortcodeDataset
  } catch (packagedError) {
    for (const candidate of DEV_VENDORED_CANDIDATES) {
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: vendored emojibase-en-shortcodes.json has the exact EmojiShortcodeDataset JSON schema.
        return requireFromMain(resolve(__dirname, candidate)) as EmojiShortcodeDataset
      } catch {
        // Try next relative checkout location (source tree vs out/main vs out/main/chunks).
      }
    }
    throw packagedError
  }
}
