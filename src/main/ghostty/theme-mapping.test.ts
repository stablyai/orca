import { expect, it } from 'vitest'
import { ghosttyThemeFileName } from './theme-mapping'

it('keeps a literal backslash in a POSIX theme file name', () => {
  expect(ghosttyThemeFileName('/home/me/.config/ghostty/themes/My\\Theme', 'linux')).toBe(
    'My\\Theme'
  )
})

it('splits a Windows-spelled theme file path', () => {
  expect(ghosttyThemeFileName('C:\\Users\\me\\AppData\\ghostty\\themes\\Dracula', 'win32')).toBe(
    'Dracula'
  )
})
