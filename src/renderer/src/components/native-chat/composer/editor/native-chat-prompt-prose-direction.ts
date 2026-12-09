import { Extension } from '@tiptap/core'
import { createProseDirectionPlugin } from '@/lib/tiptap/prose-direction-plugin'

export const NativeChatPromptProseDirection = Extension.create({
  name: 'nativeChatPromptProseDirection',
  addProseMirrorPlugins() {
    return [
      createProseDirectionPlugin({
        blockTypes: new Set(['paragraph']),
        attribute: 'data-native-chat-prose-direction',
        readText: (node) => node.textContent
      })
    ]
  }
})
