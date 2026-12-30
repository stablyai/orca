import { describe, expect, it } from 'vitest'
import { detectLocalManagedAgentCliPresence } from './local-agent-cli-presence'

function createFileProbe(existingPaths: readonly string[]) {
  const existing = new Set(existingPaths)
  return {
    isExecutableFile: async (filePath: string) => existing.has(filePath)
  }
}

describe('detectLocalManagedAgentCliPresence', () => {
  const claudeTarget = [
    { agent: 'claude' as const, tuiAgent: 'claude' as const, executableCandidates: ['claude'] }
  ]

  it('prefers PATHEXT executables over extensionless shims on Windows overrides', async () => {
    const presence = await detectLocalManagedAgentCliPresence(
      claudeTarget,
      { agentCmdOverrides: { claude: '~\\AppData\\Roaming\\npm\\claude' } },
      {
        platform: 'win32',
        pathEnv: '',
        pathExt: '.CMD;.EXE',
        homeDir: 'C:\\Users\\alice',
        guestWindowsDriveMounts: [],
        fileProbe: createFileProbe([
          'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude',
          'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.CMD'
        ])
      }
    )

    expect(presence.claude).toEqual({
      state: 'found',
      executablePath: 'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.CMD'
    })
  })

  it('falls back to the literal extensionless Windows override after PATHEXT variants', async () => {
    const probed: string[] = []
    const presence = await detectLocalManagedAgentCliPresence(
      claudeTarget,
      { agentCmdOverrides: { claude: 'C:\\tools\\claude' } },
      {
        platform: 'win32',
        pathEnv: '',
        pathExt: '.CMD;.EXE',
        homeDir: 'C:\\Users\\alice',
        guestWindowsDriveMounts: [],
        fileProbe: {
          isExecutableFile: async (filePath: string) => {
            probed.push(filePath)
            return filePath === 'C:\\tools\\claude'
          }
        }
      }
    )

    expect(presence.claude).toEqual({ state: 'found', executablePath: 'C:\\tools\\claude' })
    expect(probed).toEqual(['C:\\tools\\claude.CMD', 'C:\\tools\\claude.EXE', 'C:\\tools\\claude'])
  })
})
