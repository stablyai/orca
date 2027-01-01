import {
  isAgentConvertibleImagePath,
  isAgentInlineImagePath
} from '#shared/native-chat/input/composer/agent-inline-image-types'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { textOnlyLabelsCopiedFiles } from '#shared/native-chat/input/composer/native-chat-clipboard-event'

/** Copied files whose text, if any, only names them: they attach as files, not prompt text. */
export function copiesOnlyFiles(text: string, filePaths: readonly string[]): boolean {
  if (!filePaths.length || !text || textOnlyLabelsCopiedFiles(text, filePaths)) {
    return filePaths.length > 0
  }
  const hasUncPath = filePaths.some((path) => path.startsWith('\\\\'))
  if (!hasUncPath && !isMacPlatform()) {
    return false
  }
  const labels = text.trim().split(/\r\n?|\n/, filePaths.length + 1)
  if (labels.length !== filePaths.length) {
    return false
  }
  if (hasUncPath) {
    // Two shares can have files with the same name. Require the complete paths, in any order.
    const paths = [...filePaths].sort()
    return labels.sort().every((label, index) => label === paths[index])
  }
  // Finder can compose accents and hide image extensions. Only trust labels beside native paths.
  const remaining = new Map<string, number>()
  for (const label of labels) {
    const key = label.normalize('NFC')
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  const names = filePaths.map((path) => path.slice(path.lastIndexOf('/') + 1).normalize('NFC'))
  // A longer filename can use a shorter one's full name as its label.
  return names
    .sort((a, b) => b.length - a.length)
    .every((name) => {
      const image = isAgentInlineImagePath(name) || isAgentConvertibleImagePath(name)
      const key = !remaining.get(name) && image ? name.slice(0, name.lastIndexOf('.')) : name
      const count = remaining.get(key)
      if (!count) {
        return false
      }
      remaining.set(key, count - 1)
      return true
    })
}
