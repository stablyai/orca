import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { Bot } from '../../shared/bot-types'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { newBotRecord } from '../bots/bot-new-record'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { GoogleConnect } from './google-connect'
import { watchGoogleSetupEngineDownloads } from './google-setup-engine-key-watch'

const BOT_A = { id: 'bot-a', folderWorkspaceId: 'folder-a' }
const BOT_B = { id: 'bot-b', folderWorkspaceId: 'folder-b' }
const FOLDER_A = folderWorkspaceKey(BOT_A.folderWorkspaceId)
const FOLDER_B = folderWorkspaceKey(BOT_B.folderWorkspaceId)
const makeRun = (overrides: Partial<GoogleSetupRun>): GoogleSetupRun => ({
  id: 'run-1',
  botId: BOT_A.id,
  state: 'running',
  mode: 'do-it-for-me',
  browserPageId: 'page-a',
  steps: { client: { status: 'active', at: 1 } },
  answers: {},
  startedAt: 1,
  updatedAt: 1,
  revision: 1,
  ...overrides
})
const makeKeyJson = (projectId: string, secret: string) =>
  `{"installed":{"client_id":"${projectId}.apps.googleusercontent.com","client_secret":"${secret}","project_id":"${projectId}","auth_uri":"https://accounts.google.com/o/oauth2/auth","token_uri":"https://oauth2.googleapis.com/token"}}`

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

describe('watchGoogleSetupEngineDownloads', () => {
  it('requires projectId provenance, routes keys across bots, avoids unwatchable loops, and tears down on forget', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-google-engine-dl-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    const downloadsDir = join(root, 'Downloads')
    let runs: GoogleSetupRun[] = [
      makeRun({ id: 'run-orphan', botId: 'bot-deleted', browserPageId: 'page-gone' }),
      makeRun({ id: 'run-a', botId: BOT_A.id, projectId: 'proj-a', browserPageId: 'page-a' }),
      makeRun({ id: 'run-b', botId: BOT_B.id, projectId: undefined, browserPageId: 'page-b' })
    ]
    const changeListeners = new Set<(r: GoogleSetupRun) => void>()
    const forgetListeners = new Set<(botId: string) => void>()
    const imported: string[] = []
    const arrivedA = Promise.withResolvers<string>()
    const refusedB = Promise.withResolvers<string>()
    const stop = watchGoogleSetupEngineDownloads(
      {
        runs: () => runs,
        botWorkspace: (id) => (id === BOT_A.id ? FOLDER_A : id === BOT_B.id ? FOLDER_B : null),
        importKey: async (text) => (imported.push(text), true),
        keyArrived: async (done) => {
          runs = runs.filter((r) => r.id !== done.id)
          arrivedA.resolve(done.id)
        },
        keyRefused: async (_r, reason) => refusedB.resolve(reason)
      },
      {
        downloadsDir: () => downloadsDir,
        workspaceOfPage: (id) => (id === 'page-a' ? FOLDER_A : id === 'page-b' ? FOLDER_B : null)
      },
      {
        onChange: (l) => (changeListeners.add(l), () => changeListeners.delete(l)),
        onForget: (l) => (forgetListeners.add(l), () => forgetListeners.delete(l))
      }
    )
    cleanups.push(stop)

    await expect.poll(() => existsSync(downloadsDir)).toBe(true)
    const keyA = makeKeyJson('proj-a', 'sec-a')
    const pathA = join(downloadsDir, 'client_secret_a.json')
    writeFileSync(pathA, keyA)
    expect(await arrivedA.promise).toBe('run-a')
    expect(imported).toEqual([keyA])
    expect(existsSync(pathA)).toBe(false)

    // Bot B has no projectId: an untrusted key must be refused, never imported or deleted.
    const attackerPath = join(downloadsDir, 'client_secret_attacker.json')
    writeFileSync(attackerPath, makeKeyJson('attacker-proj', 'sec-x'))
    expect(await refusedB.promise).toContain('project ID')
    expect(imported).toHaveLength(1)
    expect(existsSync(attackerPath)).toBe(true)

    // Arm Bot B with proj-b and Bot A with proj-a2, then forget Bot B: only Bot A's key imports.
    const runB2 = makeRun({
      id: 'run-b',
      botId: BOT_B.id,
      projectId: 'proj-b',
      browserPageId: 'page-b'
    })
    const runA2 = makeRun({
      id: 'run-a2',
      botId: BOT_A.id,
      projectId: 'proj-a2',
      browserPageId: 'page-a'
    })
    runs = [runB2, runA2]
    changeListeners.forEach((l) => (l(runB2), l(runA2)))
    forgetListeners.forEach((l) => l(BOT_B.id))
    const afterForgetPath = join(downloadsDir, 'client_secret_b.json')
    writeFileSync(afterForgetPath, makeKeyJson('proj-b', 'sec-b'))
    const keyA2 = makeKeyJson('proj-a2', 'sec-a2')
    writeFileSync(join(downloadsDir, 'client_secret_a2.json'), keyA2)
    await expect.poll(() => imported.includes(keyA2)).toBe(true)
    expect(imported).toEqual([keyA, keyA2])
    expect(existsSync(afterForgetPath)).toBe(true)

    // Unwatchable dir: silent on Step 1, reports once on client active without looping on key-missed.
    const blockerFile = join(root, 'not-a-dir')
    writeFileSync(blockerFile, 'x')
    let uRun = makeRun({ id: 'run-u', botId: BOT_A.id, browserPageId: 'page-a', steps: {} })
    const uChanges = new Set<(r: GoogleSetupRun) => void>()
    const uRefusals: string[] = []
    const uRefused = Promise.withResolvers<string>()
    cleanups.push(
      watchGoogleSetupEngineDownloads(
        {
          runs: () => [uRun],
          botWorkspace: (id) => (id === BOT_A.id ? FOLDER_A : null),
          importKey: async () => true,
          keyArrived: async () => {},
          keyRefused: async (_r, reason) => {
            uRefusals.push(reason)
            uRun = { ...uRun, keyMissed: { at: 2, reason } }
            uChanges.forEach((l) => l(uRun))
            uRefused.resolve(reason)
          }
        },
        { downloadsDir: () => join(blockerFile, 'Downloads'), workspaceOfPage: () => FOLDER_A },
        { onChange: (l) => (uChanges.add(l), () => uChanges.delete(l)), onForget: () => () => {} }
      )
    )
    await Promise.resolve()
    expect(uRefusals).toEqual([])
    uRun = { ...uRun, steps: { client: { status: 'active', at: 2 } } }
    uChanges.forEach((l) => l(uRun))
    expect(await uRefused.promise).toContain('Downloads folder')
    uChanges.forEach((l) => l(uRun))
    await Promise.resolve()
    expect(uRefusals).toHaveLength(1)
  })

  it('arms saved runs via installGoogleSetupHostWatch after EISDIR recovery, and ignores load after stop', async () => {
    const setupHost = async (root: string, downloadsDir: string) => {
      const userData = join(root, 'userData')
      mkdirSync(userData, { recursive: true })
      setAppEnvironment({
        getPath: (name) =>
          name === 'userData' ? userData : name === 'downloads' ? downloadsDir : root,
        getAppPath: () => root,
        getVersion: () => '0.0.0-test',
        isPackaged: () => false,
        onWillQuit: () => {},
        exit: () => {},
        getAppMetrics: () => []
      })
      vi.resetModules()
      const { initDataPath } = await import('../persistence/loading-store/user-data-path')
      initDataPath()
      const { installGoogleConnect } = await import('./google-connect-slot')
      const { googleSetupRuns } = await import('./google-setup-runs')
      const { installGoogleSetupHostWatch } = await import('./google-setup-host-watch')
      const bot: Bot = {
        ...newBotRecord({ name: 'Bot A' }, 1),
        id: BOT_A.id,
        folder: join(root, 'bot-a'),
        folderWorkspaceId: BOT_A.folderWorkspaceId
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installGoogleSetupHostWatch only reads runtime.bots.list() when arming and importing.
      const runtime = { bots: { list: () => [bot] } } as unknown as OrcaRuntimeService
      return {
        runsFile: join(userData, 'orca-google-setup-runs.json'),
        installGoogleConnect,
        googleSetupRuns,
        installGoogleSetupHostWatch,
        runtime
      }
    }

    const savedRun = makeRun({
      id: 'run-saved',
      botId: BOT_A.id,
      projectId: 'proj-saved',
      browserPageId: 'page-a'
    })

    // Disposed before initial load settles: listener must be removed so load never queries tabs.
    const earlyRoot = mkdtempSync(join(tmpdir(), 'orca-google-engine-early-'))
    cleanups.push(() => rmSync(earlyRoot, { recursive: true, force: true }))
    const earlyDownloads = join(earlyRoot, 'Downloads')
    const early = await setupHost(earlyRoot, earlyDownloads)
    writeFileSync(early.runsFile, JSON.stringify({ runs: { [BOT_A.id]: savedRun } }))
    let earlyTabLookups = 0
    const stopEarly = early.installGoogleSetupHostWatch(early.runtime, {
      getWorktreeIdForTab: () => {
        earlyTabLookups += 1
        return FOLDER_A
      },
      engineDownloadsDir: () => earlyDownloads
    })
    stopEarly()
    await early.googleSetupRuns().load()
    expect(earlyTabLookups).toBe(0)
    expect(existsSync(earlyDownloads)).toBe(false)

    // Transient read failure on cold load (directory at runsFile -> EISDIR), then storage recovers.
    const recoverRoot = mkdtempSync(join(tmpdir(), 'orca-google-engine-recover-'))
    cleanups.push(() => rmSync(recoverRoot, { recursive: true, force: true }))
    const recoverDownloads = join(recoverRoot, 'Downloads')
    const recover = await setupHost(recoverRoot, recoverDownloads)
    mkdirSync(recover.runsFile)
    const imported: string[] = []
    const importedReady = Promise.withResolvers<string>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: importKey only invokes connect.importClient on the installed GoogleConnect handle.
    recover.installGoogleConnect({
      importClient: async (text: string) => {
        imported.push(text)
        importedReady.resolve(text)
      }
    } as unknown as GoogleConnect)
    cleanups.push(() => recover.installGoogleConnect(null))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanups.push(() => warnSpy.mockRestore())

    let recoverTabLookups = 0
    cleanups.push(
      recover.installGoogleSetupHostWatch(recover.runtime, {
        getWorktreeIdForTab: () => {
          recoverTabLookups += 1
          return FOLDER_A
        },
        engineDownloadsDir: () => recoverDownloads
      })
    )
    await expect(recover.googleSetupRuns().load()).rejects.toThrow(/EISDIR/)
    expect(recoverTabLookups).toBe(0)
    expect(existsSync(recoverDownloads)).toBe(false)

    rmSync(recover.runsFile, { recursive: true, force: true })
    writeFileSync(recover.runsFile, JSON.stringify({ runs: { [BOT_A.id]: savedRun } }))
    await recover.googleSetupRuns().load()
    await expect.poll(() => existsSync(recoverDownloads)).toBe(true)

    const keyJson = makeKeyJson('proj-saved', 'sec-saved')
    const keyPath = join(recoverDownloads, 'client_secret_saved.json')
    writeFileSync(keyPath, keyJson)
    expect(await importedReady.promise).toBe(keyJson)
    expect(imported).toEqual([keyJson])
    await expect.poll(() => existsSync(keyPath)).toBe(false)
  })

  it('skips tab sync while unloaded, drops closed tabs, and re-arms when the same page id returns', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-google-engine-tabs-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    const downloadsDir = join(root, 'Downloads')

    const tabListeners = new Set<() => void>()
    const emitTabsChanged = () => tabListeners.forEach((l) => l())
    const openPages = new Map<string, string>()
    let loaded = false
    let runsReads = 0
    const runA = makeRun({
      id: 'run-a',
      botId: BOT_A.id,
      projectId: 'proj-a',
      browserPageId: 'page-a'
    })
    const runB = makeRun({
      id: 'run-b',
      botId: BOT_B.id,
      projectId: 'proj-b',
      browserPageId: 'page-b'
    })
    const imported: string[] = []
    const arrived: string[] = []
    let releaseImport: (() => void) | null = null
    let holdNextImport = false

    cleanups.push(
      watchGoogleSetupEngineDownloads(
        {
          runs: () => {
            runsReads += 1
            return [runA, runB]
          },
          botWorkspace: (id) => (id === BOT_A.id ? FOLDER_A : id === BOT_B.id ? FOLDER_B : null),
          importKey: async (text) => {
            if (holdNextImport) {
              holdNextImport = false
              await new Promise<void>((resolve) => {
                releaseImport = resolve
              })
            }
            imported.push(text)
            return true
          },
          keyArrived: async (done) => {
            arrived.push(done.id)
          },
          keyRefused: async () => {}
        },
        {
          downloadsDir: () => downloadsDir,
          workspaceOfPage: (id) => openPages.get(id) ?? null,
          onTabsChanged: (l) => (tabListeners.add(l), () => tabListeners.delete(l))
        },
        {
          onChange: () => () => {},
          onForget: () => () => {},
          isLoaded: () => loaded,
          syncOnInstall: false
        }
      )
    )

    // Unloaded store: tab churn must not read runs or start watching Downloads.
    openPages.set('page-a', FOLDER_A)
    emitTabsChanged()
    expect(runsReads).toBe(0)
    expect(existsSync(downloadsDir)).toBe(false)

    // Once loaded, tab events arm open pages, keep the watch alive while another stays open,
    // and re-arm the same page id after a full close (e.g. sidecar install-park restart) without onChange.
    loaded = true
    openPages.set('page-b', FOLDER_B)
    emitTabsChanged()
    await expect.poll(() => existsSync(downloadsDir)).toBe(true)

    openPages.delete('page-a')
    emitTabsChanged()
    const keyB = makeKeyJson('proj-b', 'sec-b')
    writeFileSync(join(downloadsDir, 'client_secret_b.json'), keyB)
    await expect.poll(() => imported).toEqual([keyB])

    openPages.delete('page-b')
    emitTabsChanged()

    // Re-opening page-a with the same page id re-arms the watch without any run onChange event.
    // Closing and reopening page-a while importKey commits still completes keyArrived for run-a.
    holdNextImport = true
    openPages.set('page-a', FOLDER_A)
    emitTabsChanged()
    const keyA = makeKeyJson('proj-a', 'sec-a')
    writeFileSync(join(downloadsDir, 'client_secret_a.json'), keyA)
    await expect.poll(() => releaseImport !== null).toBe(true)
    openPages.delete('page-a')
    emitTabsChanged()
    openPages.set('page-a', FOLDER_A)
    emitTabsChanged()
    releaseImport!()
    await expect.poll(() => arrived).toEqual(['run-b', 'run-a'])
    expect(imported).toEqual([keyB, keyA])
  })
})
