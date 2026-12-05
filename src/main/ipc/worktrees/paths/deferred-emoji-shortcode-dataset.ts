import { installSiblingRequire } from '../../../../shared/runtime/install-sibling-require'
import type { EmojiShortcodeDataset } from '../../../../shared/text/emoji-shortcode-catalog'

// Defer the 166KB catalog; packaged require resolves the builder-copied file in Resources/node_modules outside app.asar.
const requireFromMain = installSiblingRequire(__filename)

export function requireEmojiShortcodeDataset(): EmojiShortcodeDataset {
  return requireFromMain('emojibase-data/en/shortcodes/emojibase.json') as EmojiShortcodeDataset
}
