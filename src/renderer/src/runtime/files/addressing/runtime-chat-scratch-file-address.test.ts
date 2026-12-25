import { describe, expect, it } from 'vitest'
import { chatScratchFileAddress } from './runtime-chat-scratch-file-address'

const ID = '0123456789abcdef0123456789abcdef'

describe('chatScratchFileAddress', () => {
  it.each([
    [`/state/chat-scratch/${ID}`, `/state/chat-scratch/${ID}`, ''],
    [`/state/chat-scratch/${ID}/item-1/shots`, `/state/chat-scratch/${ID}`, 'item-1/shots'],
    [`C:\\state\\chat-scratch\\${ID}\\item-1`, `C:\\state\\chat-scratch\\${ID}`, 'item-1'],
    [`C:/state/chat-scratch/${ID}/item-1`, `C:\\state\\chat-scratch\\${ID}`, 'item-1']
  ])('addresses %s by its chat folder', (folder, root, relativePath) => {
    expect(chatScratchFileAddress(folder)).toEqual({
      root,
      worktreeSelector: `path:${root}`,
      relativePath
    })
  })

  it.each([
    '/state/chat-scratch',
    `/state/chat-scratch/${ID}0/item-1`,
    `/state/xchat-scratch/${ID}/item-1`
  ])('refuses %s', (folder) => {
    expect(chatScratchFileAddress(folder)).toBeNull()
  })
})
