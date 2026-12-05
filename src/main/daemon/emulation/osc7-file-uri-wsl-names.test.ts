import { describe, expect, it } from 'vitest'
import { parseFileUriPathParts } from './osc7-file-uri'

describe('WSL terminal cwd from OSC 7', () => {
  it('reports a folder named a\\b as that folder, not the nested a/b', () => {
    const parsed = parseFileUriPathParts('file://host/home/u/a%5Cb', { wslDistro: 'Ubuntu' })
    expect(parsed?.path).toBe('\\\\wsl.localhost\\Ubuntu\\home\\u\\ab')
  })
})
