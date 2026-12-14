import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
    const id = '11111111-1111-4111-8111-111111111111'
    const sib = '22222222-2222-4222-8222-222222222222'
    const dbOf = (dir: string, conv = id) => join(dir, 'conversations', `${conv}.db`)
    const logsOf = (dir: string) => join(dir, 'brain', id, '.system_generated', 'logs')
    const compact = join(logsOf(origin), 'transcript.jsonl')
    const full = join(logsOf(origin), 'transcript_full.jsonl')
    await mkdir(join(origin, 'conversations'), { recursive: true })
    await mkdir(logsOf(origin), { recursive: true })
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
      const turn = await slotLookup.withAntigravitySlotTurns([origin, `${origin}/.`], async () => 1)
      expect(turn).toBe(1)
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
      const blocked = await store.prepareAntigravitySessionStore({
        ...base,
        isConversationOwnedByOtherChat: () => true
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
      const tRes = [await term('no'), await term(id, () => true), await term(id)]
      expect(tRes).toEqual([false, false, true])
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
