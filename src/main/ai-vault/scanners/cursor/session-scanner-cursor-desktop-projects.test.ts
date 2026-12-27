import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { cursorWorkspaceSlug } from '../../../../shared/agent-launch/cursor-workspace-slug'
import { createAiVaultScopeCwdMatcher } from '../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { buildAiVaultServiceEnv } from '../../scan-service/session-scanner-service-env'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'
import {
  createCursorDesktopProjectResolver,
  defaultCursorWorkspaceStorageDir
} from './session-scanner-cursor-desktop-projects'

async function writeWorkspaceRecord(storageDir: string, name: string, folderUri: string) {
  await mkdir(join(storageDir, name), { recursive: true })
  await writeFile(join(storageDir, name, 'workspace.json'), JSON.stringify({ folder: folderUri }))
}

describe('Cursor Desktop project location recovery', () => {
  const originalXdgConfigHome = process.env.XDG_CONFIG_HOME

  afterEach(() => {
    if (originalXdgConfigHome === undefined) {
      delete process.env.XDG_CONFIG_HOME
    } else {
      process.env.XDG_CONFIG_HOME = originalXdgConfigHome
    }
  })

  it('resolves Cursor Desktop workspaceStorage defaults across macOS, Windows, and Linux', () => {
    expect(defaultCursorWorkspaceStorageDir('darwin', '/Users/alice', {})).toBe(
      '/Users/alice/Library/Application Support/Cursor/User/workspaceStorage'
    )
    expect(
      defaultCursorWorkspaceStorageDir('win32', 'C:\\Users\\alice', {
        APPDATA: 'D:\\Profiles\\alice\\Roaming'
      })
    ).toBe('D:\\Profiles\\alice\\Roaming\\Cursor\\User\\workspaceStorage')
    expect(
      defaultCursorWorkspaceStorageDir('win32', 'C:\\Users\\alice', {
        AppData: 'D:\\Profiles\\alice\\Roaming'
      })
    ).toBe('D:\\Profiles\\alice\\Roaming\\Cursor\\User\\workspaceStorage')
    expect(
      defaultCursorWorkspaceStorageDir('win32', 'C:\\Users\\alice', { APPDATA: 'relative\\dir' })
    ).toBe('C:\\Users\\alice\\AppData\\Roaming\\Cursor\\User\\workspaceStorage')
    expect(
      defaultCursorWorkspaceStorageDir('linux', '/home/alice', {
        XDG_CONFIG_HOME: '/srv/alice/config'
      })
    ).toBe('/srv/alice/config/Cursor/User/workspaceStorage')
    expect(
      defaultCursorWorkspaceStorageDir('linux', '/home/alice', { XDG_CONFIG_HOME: 'relative/dir' })
    ).toBe('/home/alice/.config/Cursor/User/workspaceStorage')
    expect(defaultCursorWorkspaceStorageDir('linux', '/home/alice', {})).toBe(
      '/home/alice/.config/Cursor/User/workspaceStorage'
    )
  })

  it('forwards XDG_CONFIG_HOME and APPDATA to the AI vault scanner environment', () => {
    const linuxEnv = buildAiVaultServiceEnv({ XDG_CONFIG_HOME: '/srv/alice/config' }, 'linux')
    expect(linuxEnv.XDG_CONFIG_HOME).toBe('/srv/alice/config')
    const winEnv = buildAiVaultServiceEnv(
      { AppData: 'C:\\Users\\alice\\AppData\\Roaming' },
      'win32'
    )
    expect(winEnv.APPDATA).toBe('C:\\Users\\alice\\AppData\\Roaming')
  })

  it('matches Windows transcript buckets and encoded drive URIs case-insensitively while keeping collisions ambiguous', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-cursor-win-'))
    try {
      const storageDir = join(tempDir, 'workspaceStorage')
      // Cursor Desktop on Windows writes percent-encoded lowercase drive letters into workspace.json.
      await writeWorkspaceRecord(storageDir, 'opc-lower', 'file:///c%3A/Dev/simulations/opc')
      await writeWorkspaceRecord(storageDir, 'opc-upper-slash', 'file:///C:/Dev/simulations/opc/')
      await writeWorkspaceRecord(storageDir, 'drive-root', 'file:///d%3A///')
      await writeWorkspaceRecord(storageDir, 'ambiguous-hyphen', 'file:///c%3A/Dev/my-app')
      await writeWorkspaceRecord(storageDir, 'ambiguous-nested', 'file:///C:/Dev/my/app')

      const resolve = createCursorDesktopProjectResolver({
        platform: 'win32',
        cursorProjectsDir: 'C:\\Users\\alice\\.cursor\\projects',
        cursorWorkspaceStorageDir: storageDir
      })

      const opcTranscript =
        'C:\\Users\\alice\\.cursor\\projects\\c-Dev-simulations-opc\\agent-transcripts\\83e98eef-916b-4d99-95bf-bc66fab9741e\\83e98eef-916b-4d99-95bf-bc66fab9741e.jsonl'
      const resolvedOpc = await resolve(opcTranscript)
      expect(resolvedOpc).toBe('C:\\Dev\\simulations\\opc')
      expect(
        createAiVaultScopeCwdMatcher(['C:\\Dev\\simulations\\opc'])(resolvedOpc, opcTranscript)
      ).toBe(true)
      // Drive-letter case drift on the projects root still matches the same transcript.
      expect(await resolve(`c${opcTranscript.slice(1)}`)).toBe('C:\\Dev\\simulations\\opc')
      // Multi-slash drive roots keep their root separator and uppercase drive letter.
      expect(
        await resolve(
          'C:\\Users\\alice\\.cursor\\projects\\d\\agent-transcripts\\44444444-4444-4444-8444-444444444444\\44444444-4444-4444-8444-444444444444.jsonl'
        )
      ).toBe('D:\\')

      const ambiguousTranscript =
        'C:\\Users\\alice\\.cursor\\projects\\c-Dev-my-app\\agent-transcripts\\33333333-3333-4333-8333-333333333333\\33333333-3333-4333-8333-333333333333.jsonl'
      expect(await resolve(ambiguousTranscript)).toBeNull()
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')(
    'recovers transcript-only Cursor sessions from the default Linux workspaceStorage in All and Workspace scans',
    async () => {
      const home = await mkdtemp(join(tmpdir(), 'orca-cursor-linux-'))
      try {
        const xdgConfig = join(home, 'xdg-config')
        process.env.XDG_CONFIG_HOME = xdgConfig
        const storageDir = join(xdgConfig, 'Cursor', 'User', 'workspaceStorage')
        const folder = join(home, 'work-app')
        await mkdir(folder, { recursive: true })
        const folderUri = pathToFileURL(folder).toString()
        await writeWorkspaceRecord(storageDir, 'first', folderUri)
        // Trailing slash on the same folder does not create a false collision.
        await writeWorkspaceRecord(storageDir, 'first-slash', `${folderUri}/`)

        const { cursorWorkspaceStorageDir: _omitDefault, ...baseRoots } = isolatedScanRoots(home)
        const roots = {
          ...baseRoots,
          platform: 'linux' as const,
          cursorProjectsDir: join(home, '.cursor', 'projects')
        }
        const sessionId = '11111111-1111-4111-8111-111111111111'
        const transcript = join(
          roots.cursorProjectsDir,
          cursorWorkspaceSlug(folder),
          'agent-transcripts',
          sessionId,
          `${sessionId}.jsonl`
        )
        await writeJsonlFile(transcript, [
          { role: 'user', message: { content: 'Cursor history test' } }
        ])

        const allScan = await scanAiVaultSessions(roots)
        expect(allScan.sessions.map((session) => session.cwd)).toEqual([folder])

        const workspaceScan = await scanAiVaultSessions({
          ...roots,
          scopePaths: [folder],
          scopeOnly: true
        })
        expect(workspaceScan.sessions.map((session) => session.cwd)).toEqual([folder])
        expect(workspaceScan.sessions.map((session) => session.filePath)).toEqual([transcript])
      } finally {
        await rm(home, { recursive: true, force: true })
      }
    }
  )
})
