import { describe, expect, it } from 'vitest'
import { deleteEnvKey } from './delete-env-key'

describe('deleteEnvKey', () => {
  it('matches case-insensitively on win32 only', () => {
    const win = { Claude_Code_OAuth_Token: 'tok', KEEP: '1' }
    deleteEnvKey(win, 'CLAUDE_CODE_OAUTH_TOKEN', 'win32')
    expect(win).toEqual({ KEEP: '1' })
    const posix = { Claude_Code_OAuth_Token: 'tok' }
    deleteEnvKey(posix, 'CLAUDE_CODE_OAUTH_TOKEN', 'linux')
    expect(posix).toEqual({ Claude_Code_OAuth_Token: 'tok' })
  })
})
