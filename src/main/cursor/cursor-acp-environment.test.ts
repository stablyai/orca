import { describe, expect, it } from 'vitest'
import { scrubCursorAcpEnvironment } from './cursor-acp-environment'

describe('scrubCursorAcpEnvironment', () => {
  it('drops Git Bash from a Windows Cursor child so its hooks run in PowerShell (#50797)', () => {
    const env = {
      PATH: 'C:\\Windows',
      MSYSTEM: 'MINGW64',
      EXEPATH: 'C:\\Program Files\\Git',
      SHELL: 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'
    }
    expect(scrubCursorAcpEnvironment(env, 'win32')).toEqual(['MSYSTEM', 'EXEPATH', 'SHELL'])
    expect(env).toEqual({ PATH: 'C:\\Windows' })
  })

  it("keeps SHELL on other platforms, where it is the user's own shell", () => {
    const env = { SHELL: '/bin/bash' }
    expect(scrubCursorAcpEnvironment(env, 'linux')).toEqual([])
    expect(env).toEqual({ SHELL: '/bin/bash' })
  })
})
