import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { GoogleSetupRun } from '#shared/google/google-setup-run'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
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
    await expect.poll(() => imported.includes(keyA2), { timeout: 5_000 }).toBe(true)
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
})
