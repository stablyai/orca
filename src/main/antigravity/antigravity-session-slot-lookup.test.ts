import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareAntigravitySlotTerminalResume } from '../ai-vault/deletion/host-session-delete'
import {
  configureRemoteAiVaultSessionDelete,
  getRemoteAiVaultSessionDeleteDeps
} from '../ai-vault/deletion/ai-vault-remote-delete-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as appEnv from '../../shared/app-lifecycle/app-environment'
import { initOrcaProfilePaths } from '../orca-profiles/profile-storage-paths'
import * as slotLookup from './antigravity-session-slot-lookup'
import * as store from './antigravity-session-store'
import { ANTIGRAVITY_TRANSCRIPT_IMPORT as imp } from './antigravity-transcript-import'

const dirs: string[] = []
afterEach(() => Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))))

describe('cleared isolated-slot Antigravity resume & import', () => {
  it('imports, cross-slot migrates, terminal-prepares, and enforces ownership without touching siblings', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-agy-cleared-')))
    dirs.push(root)
    const [dataDir, userHome] = [join(root, 'data'), join(root, 'home')]
    const geminiDir = join(userHome, '.gemini')
    const canonical = store.antigravityCanonicalAppDataDir(geminiDir, false)
    const origin = store.antigravitySessionSlotDir(dataDir, 'chat-origin')
    const [id, sib] = ['conv-1', 'conv-2']
    const dbOf = (dir: string, conv = id) => join(dir, 'conversations', `${conv}.db`)
    const logsOf = (dir: string) => join(dir, 'brain', id, '.system_generated', 'logs')
    const logs = logsOf(origin)
    const [compact, full] = [join(logs, 'transcript.jsonl'), join(logs, 'transcript_full.jsonl')]
    await mkdir(join(origin, 'conversations'), { recursive: true })
    await mkdir(logs, { recursive: true })
    await writeFile(dbOf(origin), 'cleared-db')
    await writeFile(dbOf(origin, sib), 'sibling-db')
    await writeFile(compact, '{"content":"c"}\n')
    await writeFile(full, '{"content":"f"}\n')
    const prev = appEnv.hasAppEnvironment() ? appEnv.getAppEnvironment() : null
    const noop = () => undefined
    const d = () => dataDir
    appEnv.setAppEnvironment({
      isPackaged: () => false,
      getPath: d,
      getAppPath: d,
      getVersion: () => '0.0.0',
      onWillQuit: noop,
      exit: noop,
      getAppMetrics: () => []
    })
    initOrcaProfilePaths()
    try {
      const q = { providerSessionId: id, store: canonical, launchEnv: {}, workspaceCwd: '' }
      const admit = (p: string) => imp.admitTranscriptPath({ store: canonical, transcriptPath: p })
      const hits = [await imp.findTranscript(q), await admit(compact), await admit(dbOf(origin))]
      expect(hits).toEqual([full, full, null])
      expect(
        await slotLookup.withAntigravitySlotTurns([origin, `${origin}/.`], async () => 1)
      ).toBe(1)
      const base = {
        dataDirectory: dataDir,
        sessionId: 'chat-adopted',
        geminiDir,
        canonicalAppDataDir: canonical,
        isOrcaOwnedHome: false,
        userHome,
        isGoogleLogin: false,
        clearOverrideAuthState: false,
        resumeNativeId: id
      }
      const owned = () => true
      const blocked = await store.prepareAntigravitySessionStore({
        ...base,
        isConversationOwnedByOtherChat: owned
      })
      expect(blocked.commitMigration).toBeUndefined()
      const adopted = await store.prepareAntigravitySessionStore(base)
      await adopted.commitMigration?.()
      expect(await readFile(dbOf(adopted.slotDir), 'utf8')).toBe('cleared-db')
      expect(await readFile(dbOf(origin, sib), 'utf8')).toBe('sibling-db')
      await expect(lstat(dbOf(origin))).rejects.toMatchObject({ code: 'ENOENT' })
      const filePath = join(logsOf(adopted.slotDir), 'transcript_full.jsonl')
      const term = (sessionId: string, isConversationOwned?: () => boolean) =>
        slotLookup.prepareAntigravitySlotResumeForTerminal({
          dataDirectory: dataDir,
          filePath,
          userHome,
          sessionId,
          isConversationOwned
        })
      expect([await term('no'), await term(id, owned)]).toEqual([false, false])
      const before = getRemoteAiVaultSessionDeleteDeps()
      const events: string[] = []
      vi.stubEnv('HOME', userHome)
      vi.stubEnv('USERPROFILE', userHome)
      configureRemoteAiVaultSessionDelete({
        ...before,
        invalidateBackgroundCache: async (paths) => {
          events.push(...paths)
        },
        onLocalSessionDeleted: () => {
          events.push('migrated')
        }
      })
      try {
        const resume = () =>
          prepareAntigravitySlotTerminalResume({
            agent: 'antigravity',
            filePath,
            sessionId: id,
            fork: false
          })
        await resume()
        await resume()
        expect(events).toEqual([
          filePath,
          join(logsOf(adopted.slotDir), 'transcript.jsonl'),
          'migrated'
        ])
      } finally {
        configureRemoteAiVaultSessionDelete(before)
        vi.unstubAllEnvs()
      }
      expect(await readFile(dbOf(canonical), 'utf8')).toBe('cleared-db')
      await expect(lstat(dbOf(adopted.slotDir))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      if (prev) {
        appEnv.setAppEnvironment(prev)
        initOrcaProfilePaths()
      }
    }
  })
})
