import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { removeAiVaultSessionPathPermanently } from './ai-vault-remote-delete-registry'
import { deleteHostAiVaultSession } from './host-session-delete'
import { deleteAiVaultSessionFile, type AiVaultSessionPathRemover } from './session-delete'
import {
  validateAiVaultSessionDeleteTarget,
  type ValidateAiVaultSessionDeleteTargetArgs
} from './session-delete-target'
import { scanAiVaultSessions } from '../session-scanner'
import { isolatedScanRoots } from '../scanner-fixtures/session-scanner-test-fixtures'
import {
  invalidateSessionParseCacheEntry,
  resetSessionParseCacheForTests
} from '../parse-cache/session-parse-cache-store'
import { antigravitySiblingTranscriptPath } from '../scanners/antigravity/session-scanner-antigravity-paths'
import {
  containedBatchDeleteCommand,
  WSL_CONTAINED_DELETE_SCRIPT
} from '../../wsl/filesystem/wsl-contained-delete'
import * as wslPaths from '../../../shared/file-access/wsl-paths'
import * as scanRoots from '../discovery/ai-vault-scan-roots'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'

const LINE = `${JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>delete me cleanly</USER_REQUEST>', created_at: '2026-11-30T10:00:00.000Z' })}\n`
const CONV_EXTS = ['.db', '.db-wal', '.db-shm', '.db-journal', '.pb', '.meta']
const transcriptOf = (home: string, id: string, file = 'transcript.jsonl') =>
  join(home, 'brain', id, '.system_generated', 'logs', file)
const rejected = (reason: string) => ({ outcome: 'rejected', agent: 'antigravity', reason })

function writeTranscript(home: string, id: string, content = '{}\n'): string {
  const file = transcriptOf(home, id)
  mkdirSync(join(home, 'brain', id, '.system_generated', 'logs'), { recursive: true })
  writeFileSync(file, content)
  return file
}

function seedConversation(home: string, id: string, withFull = false) {
  const transcriptPath = writeTranscript(home, id, LINE)
  const fullTranscriptPath = transcriptOf(home, id, 'transcript_full.jsonl')
  if (withFull) {
    writeFileSync(fullTranscriptPath, LINE)
  }
  mkdirSync(join(home, 'brain', id, 'scratch'), { recursive: true })
  writeFileSync(join(home, 'brain', id, 'scratch', 'note.md'), 'scratch')
  for (const dir of ['conversations', 'annotations', 'presence']) {
    mkdirSync(join(home, dir), { recursive: true })
  }
  const companions = [
    ...CONV_EXTS.map((ext) => join(home, 'conversations', `${id}${ext}`)),
    join(home, 'annotations', `${id}.pbtxt`),
    join(home, 'presence', `${id}.lock`)
  ]
  companions.forEach((file) => writeFileSync(file, 'data'))
  return { transcriptPath, fullTranscriptPath, brainDir: join(home, 'brain', id), companions }
}

describe('Antigravity AI Vault session deletion', () => {
  let root: string
  const cliHomeOf = (base = root) => join(base, '.gemini', 'antigravity-cli')
  const deleteAgy = (
    filePath: string,
    extra: Partial<ValidateAiVaultSessionDeleteTargetArgs> & { sessionId?: string } = {},
    remover: AiVaultSessionPathRemover = removeAiVaultSessionPathPermanently
  ) =>
    deleteAiVaultSessionFile(
      {
        agent: 'antigravity',
        filePath,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        rootOptions: { antigravityAppHome: root },
        ...extra
      },
      remover
    )

  beforeEach(() => {
    resetSessionParseCacheForTests()
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-agy-delete-')))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    resetSessionParseCacheForTests()
    rmSync(root, { recursive: true, force: true })
  })

  it('removes companions before brain/<id>, preserves siblings and shared registries, and never reappears on rescan', async () => {
    const cliHome = cliHomeOf()
    const targetId = '11111111-1111-4111-8111-111111111111'
    const siblingId = '22222222-2222-4222-8222-222222222222'
    const target = seedConversation(cliHome, targetId, true)
    const sibling = seedConversation(cliHome, siblingId)
    const summariesDb = join(cliHome, 'conversation_summaries.db')
    const historyFile = join(cliHome, 'history.jsonl')
    writeFileSync(summariesDb, 'shared-index')
    writeFileSync(historyFile, '{"display":"hello","workspace":"/tmp","timestamp":1}\n')

    const scanOptions = {
      ...isolatedScanRoots(root),
      antigravityBrainDir: undefined,
      antigravityAppHome: root,
      includeAntigravityIdeSessions: true
    }
    const before = await scanAiVaultSessions(scanOptions)
    expect(before.sessions.map((s) => s.sessionId).sort()).toEqual([targetId, siblingId])

    const removalOrder: string[] = []
    const res = await deleteAgy(
      target.fullTranscriptPath,
      { sessionId: targetId, rootOptions: scanOptions },
      async (r) => {
        removalOrder.push(r.path)
        await removeAiVaultSessionPathPermanently(r)
      }
    )
    expect(res).toEqual({ outcome: 'deleted' })
    expect(removalOrder).toEqual([...target.companions, target.brainDir])
    expect([target.brainDir, ...target.companions].filter(existsSync)).toEqual([])
    expect(
      [sibling.brainDir, sibling.companions[0], summariesDb, historyFile].every(existsSync)
    ).toBe(true)

    const siblingTranscript = antigravitySiblingTranscriptPath(target.fullTranscriptPath)
    expect(siblingTranscript).toBe(target.transcriptPath)
    invalidateSessionParseCacheEntry(target.fullTranscriptPath)
    invalidateSessionParseCacheEntry(siblingTranscript!)
    const after = await scanAiVaultSessions(scanOptions)
    expect(after.sessions.map((s) => s.sessionId)).toEqual([siblingId])
  })

  it('supports antigravity-ide, antigravity desktop, Orca antigravity-chat, isolated agy-sessions slots, and WSL roots', async () => {
    const chatHome = join(root, 'userData', 'antigravity-chat', 'antigravity-acp')
    const slotsRoot = join(root, 'userData', 'agy-sessions')
    const slotHome = join(slotsRoot, '0123456789abcdef0123456789abcdef')
    const wslHome = join(root, 'wsl-ubuntu-home')
    const id = '33333333-3333-4333-8333-333333333333'
    const siblingId = '55555555-5555-4555-8555-555555555555'
    const sibling = seedConversation(slotHome, siblingId)
    const homes = [
      join(root, '.gemini', 'antigravity-ide'),
      join(root, '.gemini', 'antigravity'),
      chatHome,
      slotHome,
      cliHomeOf(wslHome)
    ]
    const rootOptions = {
      antigravityAppHome: root,
      antigravityChatBrainDir: join(chatHome, 'brain'),
      antigravitySessionSlotsDirs: [slotsRoot],
      includeAntigravityIdeSessions: true
    }
    for (const item of homes.map((h) => seedConversation(h, id))) {
      const res = await deleteAgy(item.transcriptPath, { rootOptions, wslHomeDirs: [wslHome] })
      expect(res).toEqual({ outcome: 'deleted' })
      expect([item.brainDir, item.companions[0]].filter(existsSync)).toEqual([])
    }
    expect([sibling.brainDir, sibling.companions[0]].every(existsSync)).toBe(true)
    const bad = seedConversation(join(slotsRoot, 'not-a-slot-hash'), id)
    expect(await deleteAgy(bad.transcriptPath, { rootOptions })).toEqual(
      rejected('undiscoverable-path')
    )
  })

  it('rechecks the WSL home after waiting for cleanup eligibility', async () => {
    const wslHome = join(root, 'wsl-previous')
    const { transcriptPath } = seedConversation(
      cliHomeOf(wslHome),
      '88888888-0000-4000-8000-000000000000'
    )
    const unc = vi.spyOn(wslPaths, 'isWslUncPath')
    const homes = vi.spyOn(scanRoots, 'getAiVaultWslHomeDirs').mockResolvedValue([wslHome])
    const eligible = async () => {
      unc.mockReturnValue(true)
      homes.mockResolvedValue([])
      return true
    }
    try {
      const result = await deleteAiVaultSessionFile(
        {
          agent: 'antigravity',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          filePath: transcriptPath,
          wslHomeDirs: [wslHome]
        },
        removeAiVaultSessionPathPermanently,
        () => {},
        eligible
      )
      expect(result).toEqual(rejected('path-outside-known-roots'))
      expect(existsSync(transcriptPath)).toBe(true)
    } finally {
      unc.mockRestore()
      homes.mockRestore()
    }
  })

  it('leaves brain/<id> intact if a companion removal fails so the row stays retryable', async () => {
    const target = seedConversation(cliHomeOf(), '44444444-4444-4444-8444-444444444444')
    const res = await deleteAgy(target.transcriptPath, {}, async (r) => {
      if (r.path.endsWith('.db')) {
        throw new Error('EBUSY: resource busy or locked')
      }
      await removeAiVaultSessionPathPermanently(r)
    })
    expect(res).toEqual({
      outcome: 'failed',
      agent: 'antigravity',
      error: 'EBUSY: resource busy or locked'
    })
    expect([target.brainDir, target.transcriptPath].every(existsSync)).toBe(true)
  })

  it('rejects traversal, undiscoverable paths, mismatched sessionId, and non-local hosts', () => {
    const brain = join(cliHomeOf(), 'brain')
    const cases = [
      ['../conversations/a.db', LOCAL_EXECUTION_HOST_ID, undefined, 'path-outside-known-roots'],
      ['conv-1/notes.jsonl', LOCAL_EXECUTION_HOST_ID, undefined, 'undiscoverable-path'],
      [
        '.system_generated/logs/transcript.jsonl',
        LOCAL_EXECUTION_HOST_ID,
        undefined,
        'undiscoverable-path'
      ],
      [
        'a/b/.system_generated/logs/transcript.jsonl',
        LOCAL_EXECUTION_HOST_ID,
        undefined,
        'undiscoverable-path'
      ],
      [
        'conv-1/.system_generated/logs/transcript.jsonl',
        LOCAL_EXECUTION_HOST_ID,
        'different-conv',
        'invalid-path'
      ],
      [
        'conv-1/.system_generated/logs/transcript.jsonl',
        LOCAL_EXECUTION_HOST_ID,
        '   ',
        'invalid-path'
      ],
      [
        'conv-1/.system_generated/logs/transcript.jsonl',
        'runtime:remote-1',
        undefined,
        'non-local-host'
      ]
    ] as const
    for (const [rel, executionHostId, sessionId, reason] of cases) {
      const res = validateAiVaultSessionDeleteTarget({
        agent: 'antigravity',
        sessionId,
        filePath: join(brain, ...rel.split('/')),
        executionHostId,
        rootOptions: { antigravityAppHome: root }
      })
      expect(res).toEqual({ allowed: false, agent: 'antigravity', reason })
    }
  })

  it('requires an on-disk transcript witness before deleting brain/<id> or companions', async () => {
    const cliHome = cliHomeOf()

    // 1. Non-session directory under brain/<name> (no transcript.jsonl) must never be removed.
    const nonSessionId = 'non-session-folder'
    const nonSessionDir = join(cliHome, 'brain', nonSessionId)
    const keepFile = join(nonSessionDir, 'important.txt')
    mkdirSync(nonSessionDir, { recursive: true })
    writeFileSync(keepFile, 'do-not-delete')
    mkdirSync(join(cliHome, 'conversations'), { recursive: true })
    const orphanDb = join(cliHome, 'conversations', `${nonSessionId}.db`)
    writeFileSync(orphanDb, 'keep-db')
    expect(await deleteAgy(transcriptOf(cliHome, nonSessionId))).toEqual(
      rejected('unexpected-target-kind')
    )
    expect([nonSessionDir, keepFile, orphanDb].every(existsSync)).toBe(true)

    // 2. Orphaned companion with no brain/<id> directory must not be removed without a transcript witness.
    const orphanOnlyId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const orphanOnlyDb = join(cliHome, 'conversations', `${orphanOnlyId}.db`)
    writeFileSync(orphanOnlyDb, 'keep-orphan')
    expect(await deleteAgy(transcriptOf(cliHome, orphanOnlyId))).toEqual(
      rejected('unexpected-target-kind')
    )
    expect(existsSync(orphanOnlyDb)).toBe(true)

    // 3. Directory in place of transcript.jsonl must be rejected without touching brain/<id>.
    const dirTranscriptId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const dirTranscript = transcriptOf(cliHome, dirTranscriptId)
    mkdirSync(dirTranscript, { recursive: true })
    expect(await deleteAgy(dirTranscript)).toEqual(rejected('unexpected-target-kind'))
    expect(existsSync(dirTranscript)).toBe(true)

    // 4. Already-deleted session (no brain/<id> and no companions) remains an idempotent no-op.
    const alreadyGoneId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    expect(await deleteAgy(transcriptOf(cliHome, alreadyGoneId))).toEqual({ outcome: 'deleted' })
  })

  it.skipIf(process.platform === 'win32')(
    'rejects symlinked brain dir or symlinked companion dir/file without deleting anything',
    async () => {
      const cliHome = cliHomeOf()
      const outside = join(root, 'outside')
      const victimDir = join(outside, 'victim-dir')
      mkdirSync(join(victimDir, '.system_generated', 'logs'), { recursive: true })
      writeFileSync(join(victimDir, '.system_generated', 'logs', 'transcript.jsonl'), '{}\n')

      // 1. Symlinked brain/<id>: reject before touching real conversations/<id>.db.
      const symBrainId = '55555555-5555-4555-8555-555555555555'
      mkdirSync(join(cliHome, 'brain'), { recursive: true })
      mkdirSync(join(cliHome, 'conversations'), { recursive: true })
      symlinkSync(victimDir, join(cliHome, 'brain', symBrainId))
      const realDb = join(cliHome, 'conversations', `${symBrainId}.db`)
      writeFileSync(realDb, 'keep-me')
      expect(await deleteAgy(transcriptOf(cliHome, symBrainId))).toEqual(
        rejected('unexpected-target-kind')
      )
      expect([realDb, victimDir].every(existsSync)).toBe(true)

      // 2. Symlinked conversations/<id>.db leaf: reject without deleting brain/<id>.
      const symLeafId = '66666666-6666-4666-8666-666666666666'
      const victimFile = join(outside, 'secret.txt')
      writeFileSync(victimFile, 'secret')
      symlinkSync(victimFile, join(cliHome, 'conversations', `${symLeafId}.db`))
      expect(await deleteAgy(writeTranscript(cliHome, symLeafId))).toEqual(
        rejected('unexpected-target-kind')
      )
      expect([victimFile, join(cliHome, 'brain', symLeafId)].every(existsSync)).toBe(true)

      // 3. Symlinked conversations/ dir escaping agyHome: reject without deleting outside file or brain/<id>.
      const escapeHome = join(root, 'escape-home')
      const escapeCli = cliHomeOf(escapeHome)
      const escapeId = '77777777-7777-4777-8777-777777777777'
      const escapeTranscript = writeTranscript(escapeCli, escapeId)
      const outsideConv = join(outside, 'outside-conversations')
      mkdirSync(outsideConv, { recursive: true })
      const outsideDb = join(outsideConv, `${escapeId}.db`)
      writeFileSync(outsideDb, 'outside-secret')
      symlinkSync(outsideConv, join(escapeCli, 'conversations'))
      const r3 = await deleteAgy(escapeTranscript, {
        rootOptions: { antigravityAppHome: escapeHome }
      })
      expect(r3).toEqual(rejected('path-outside-known-roots'))
      expect([outsideDb, join(escapeCli, 'brain', escapeId)].every(existsSync)).toBe(true)

      // 4. Legitimate symlinked ~/.gemini root: allowed because realpath stays inside real root.
      const realGemini = join(root, 'external-gemini')
      const linkedHome = join(root, 'linked-home')
      mkdirSync(linkedHome, { recursive: true })
      const linkedId = '88888888-8888-4888-8888-888888888888'
      const linked = seedConversation(join(realGemini, 'antigravity-cli'), linkedId)
      symlinkSync(realGemini, join(linkedHome, '.gemini'))
      const r4 = await deleteAgy(transcriptOf(cliHomeOf(linkedHome), linkedId), {
        rootOptions: { antigravityAppHome: linkedHome }
      })
      expect(r4).toEqual({ outcome: 'deleted' })
      expect([linked.brainDir, linked.companions[0]].filter(existsSync)).toEqual([])

      // 5. Redirected/symlinked brain root pointing at a non-session folder must be rejected.
      const redirectedTarget = join(root, 'redirected-brain-target')
      const victimFolder = join(redirectedTarget, 'projects')
      mkdirSync(victimFolder, { recursive: true })
      writeFileSync(join(victimFolder, 'readme.md'), 'keep')
      const redirectedHome = join(root, 'redirected-home')
      const redirectedCli = cliHomeOf(redirectedHome)
      mkdirSync(redirectedCli, { recursive: true })
      symlinkSync(redirectedTarget, join(redirectedCli, 'brain'))
      const r5 = await deleteAgy(transcriptOf(redirectedCli, 'projects'), {
        rootOptions: { antigravityAppHome: redirectedHome }
      })
      expect(r5).toEqual(rejected('unexpected-target-kind'))
      expect(existsSync(join(victimFolder, 'readme.md'))).toBe(true)

      // 6. Symlinked .system_generated inside brain/<id> pointing to another session must be rejected.
      const realSessionId = '99999999-9999-4999-8999-111111111111'
      const spoofedId = '99999999-9999-4999-8999-222222222222'
      writeTranscript(cliHome, realSessionId)
      const spoofedDir = join(cliHome, 'brain', spoofedId)
      mkdirSync(spoofedDir, { recursive: true })
      symlinkSync(
        join(cliHome, 'brain', realSessionId, '.system_generated'),
        join(spoofedDir, '.system_generated')
      )
      expect(await deleteAgy(transcriptOf(cliHome, spoofedId))).toEqual(
        rejected('path-outside-known-roots')
      )
      expect(existsSync(spoofedDir)).toBe(true)
    }
  )

  it('batches WSL contained deletes into one sh command supporting 0-byte companions and atomic rejection', () => {
    if (process.platform !== 'win32') {
      execFileSync('sh', ['-n', '-c', WSL_CONTAINED_DELETE_SCRIPT])
    }

    const wslRoot = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\.gemini\\antigravity-cli'
    const id = '99999999-9999-4999-8999-999999999999'
    const wslEntry = (rel: string, rootDir: string, recursive: boolean) => ({
      target: parseWslUncPath(`${wslRoot}\\${rel}`)!,
      approvedRoots: [rootDir],
      recursive
    })
    const cmd = containedBatchDeleteCommand(
      [
        wslEntry(`conversations\\${id}.db`, wslRoot, false),
        wslEntry(`presence\\${id}.lock`, wslRoot, false),
        {
          target: parseWslUncPath(
            `\\\\wsl.localhost\\ubuntu\\home\\alice\\.gemini\\antigravity-cli\\brain\\${id}`
          )!,
          approvedRoots: [`${wslRoot}\\brain`],
          recursive: true
        },
        {
          target: parseWslUncPath(
            `\\\\wsl.localhost\\ubuntu\\home\\alice\\.gemini\\antigravity-cli\\brain\\${id}\\.system_generated\\logs\\transcript.jsonl`
          )!,
          approvedRoots: [`${wslRoot}\\brain\\${id}`],
          recursive: false,
          witnessOnly: true
        }
      ],
      parseWslUncPath
    )
    expect(cmd?.slice(0, 5)).toEqual([
      'sh',
      '-c',
      WSL_CONTAINED_DELETE_SCRIPT,
      'orca-wsl-delete',
      'batch'
    ])
    expect(cmd).toContain('witness file')

    if (process.platform === 'linux') {
      const cliHome = cliHomeOf()
      const seeded = seedConversation(cliHome, id)
      writeFileSync(join(cliHome, 'presence', `${id}.lock`), '')
      const asLinux = (p: string) => ({ distro: 'linux', linuxPath: p })
      const runBatch = (entries: [string, string, boolean, boolean?][], race = false) => {
        const batch = containedBatchDeleteCommand(
          entries.map(([p, r, recursive, witnessOnly]) => ({
            target: asLinux(p),
            approvedRoots: [r],
            recursive,
            ...(witnessOnly ? { witnessOnly: true } : {})
          })),
          asLinux
        )!
        if (race) {
          // Let another authorized request remove the same leaf between stat and rm.
          batch[2] = `rm() { command rm "$@" || return 1; command rm "$@"; }\n${batch[2]}`
        }
        const result = spawnSync(batch[0], batch.slice(1), { encoding: 'utf8' })
        if (result.status !== 0) {
          throw new Error(result.stderr)
        }
        return result.stderr.trim()
      }

      const empty = join(cliHome, 'presence', 'empty.lock')
      writeFileSync(empty, '')
      expect(runBatch([[empty, cliHome, false]])).toBe('')
      expect(existsSync(empty)).toBe(false)
      expect(runBatch([[empty, cliHome, false]])).toBe('ORCA_WSL_DELETE_LAST_ABSENT')
      writeFileSync(empty, '')
      expect(runBatch([[empty, cliHome, false]], true)).toContain('ORCA_WSL_DELETE_LAST_ABSENT')
      expect(existsSync(empty)).toBe(false)
      const sidecar = join(cliHome, 'presence', 'orphan.lock')
      writeFileSync(sidecar, '')
      expect(
        runBatch([
          [sidecar, cliHome, false],
          [empty, cliHome, false]
        ])
      ).toBe('ORCA_WSL_DELETE_LAST_ABSENT')
      expect(existsSync(sidecar)).toBe(false)

      runBatch([
        [join(cliHome, 'conversations', `${id}.db`), cliHome, false],
        [join(cliHome, 'conversations', `${id}.missing`), cliHome, false],
        [join(cliHome, 'presence', `${id}.lock`), cliHome, false],
        [seeded.brainDir, join(cliHome, 'brain'), true],
        [seeded.transcriptPath, seeded.brainDir, false, true]
      ])
      expect(
        [
          seeded.brainDir,
          join(cliHome, 'conversations', `${id}.db`),
          join(cliHome, 'presence', `${id}.lock`)
        ].filter(existsSync)
      ).toEqual([])

      // Missing transcript witness must reject before deleting brain/<name> or companions.
      const noWitnessDir = join(cliHome, 'brain', 'non-session-wsl')
      mkdirSync(noWitnessDir, { recursive: true })
      const noWitnessDb = join(cliHome, 'conversations', 'non-session-wsl.db')
      writeFileSync(noWitnessDb, 'keep')
      expect(() =>
        runBatch([
          [noWitnessDb, cliHome, false],
          [noWitnessDir, join(cliHome, 'brain'), true],
          [transcriptOf(cliHome, 'non-session-wsl'), noWitnessDir, false, true]
        ])
      ).toThrow()
      expect([noWitnessDir, noWitnessDb].every(existsSync)).toBe(true)

      const symId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const outside = join(root, 'outside-wsl')
      mkdirSync(outside, { recursive: true })
      const realDb = join(cliHome, 'conversations', `${symId}.db`)
      writeFileSync(realDb, 'keep')
      symlinkSync(outside, join(cliHome, 'brain', symId))
      expect(() =>
        runBatch([
          [realDb, cliHome, false],
          [join(cliHome, 'brain', symId), join(cliHome, 'brain'), true]
        ])
      ).toThrow()
      expect(existsSync(realDb)).toBe(true)
    }
  })

  it('invalidates both transcript and sibling transcript cache keys on host delete', async () => {
    const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const seeded = seedConversation(cliHomeOf(), id, true)
    const invalidated: string[][] = []
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    const res = await deleteHostAiVaultSession(
      {
        agent: 'antigravity',
        sessionId: id,
        filePath: seeded.fullTranscriptPath,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        removePath: removeAiVaultSessionPathPermanently,
        invalidateBackgroundCache: async (paths) => {
          invalidated.push(paths)
        }
      }
    )
    expect(res).toEqual({ outcome: 'deleted' })
    expect(invalidated).toEqual([[seeded.fullTranscriptPath, seeded.transcriptPath]])
  })

  it('deletes chunk-only Antigravity sessions cleanly and rejects unexpected chunk subdirs', async () => {
    const hubHome = join(root, '.gemini', 'antigravity')
    const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const chunkDir = join(hubHome, 'brain', id, '.system_generated', 'logs', 'chunks', 'transcript')
    const chunkPath = join(chunkDir, '00000000.jsonl')
    mkdirSync(chunkDir, { recursive: true })
    writeFileSync(chunkPath, '{}\n')
    mkdirSync(join(hubHome, 'conversations'), { recursive: true })
    const dbPath = join(hubHome, 'conversations', `${id}.db`)
    writeFileSync(dbPath, 'db')

    const badChunkPath = join(
      hubHome,
      'brain',
      id,
      '.system_generated',
      'logs',
      'chunks',
      'other',
      '00000000.jsonl'
    )
    expect(
      await deleteAgy(badChunkPath, {
        sessionId: id,
        rootOptions: { antigravityAppHome: root, includeAntigravityIdeSessions: true }
      })
    ).toEqual(rejected('undiscoverable-path'))
    expect(existsSync(join(hubHome, 'brain', id))).toBe(true)

    expect(
      await deleteAgy(chunkPath, {
        sessionId: id,
        rootOptions: { antigravityAppHome: root, includeAntigravityIdeSessions: true }
      })
    ).toEqual({ outcome: 'deleted' })
    expect(existsSync(join(hubHome, 'brain', id))).toBe(false)
    expect(existsSync(dbPath)).toBe(false)
  })

  it('accepts delete when selected transcript variant is stale/missing but a surviving sibling or chunk witness passes', async () => {
    const cliHome = cliHomeOf()

    // 1. Selected transcript.jsonl is missing, surviving transcript_full.jsonl passes witness validation.
    const idSibling = '12121212-1212-4121-8121-121212121212'
    const seededSibling = seedConversation(cliHome, idSibling, true)
    rmSync(seededSibling.transcriptPath)
    expect(await deleteAgy(seededSibling.transcriptPath, { sessionId: idSibling })).toEqual({
      outcome: 'deleted'
    })
    expect([seededSibling.brainDir, ...seededSibling.companions].filter(existsSync)).toEqual([])

    // 2. Selected transcript_full.jsonl is missing, surviving chunk witness passes validation.
    const idChunk = '34343434-3434-4343-8343-343434343434'
    const seededChunk = seedConversation(cliHome, idChunk, false)
    rmSync(seededChunk.transcriptPath)
    const chunkDir = join(seededChunk.brainDir, '.system_generated', 'logs', 'chunks', 'transcript')
    mkdirSync(chunkDir, { recursive: true })
    writeFileSync(join(chunkDir, '00000001.jsonl'), '{}\n')
    expect(await deleteAgy(seededChunk.fullTranscriptPath, { sessionId: idChunk })).toEqual({
      outcome: 'deleted'
    })
    expect([seededChunk.brainDir, ...seededChunk.companions].filter(existsSync)).toEqual([])

    // 3. Non-missing invalid witness (directory at transcript.jsonl) still rejects even when sibling exists.
    const idBadKind = '56565656-5656-4565-8565-565656565656'
    const seededBad = seedConversation(cliHome, idBadKind, true)
    rmSync(seededBad.transcriptPath)
    mkdirSync(seededBad.transcriptPath, { recursive: true })
    expect(await deleteAgy(seededBad.transcriptPath, { sessionId: idBadKind })).toEqual(
      rejected('unexpected-target-kind')
    )
    expect(existsSync(seededBad.brainDir)).toBe(true)

    // 4. WSL batch delete encodes chunk-directory witnesses alongside file witnesses.
    const wslRoot = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\.gemini\\antigravity-cli'
    const wslId = '78787878-7878-4787-8787-787878787878'
    const wslCmd = containedBatchDeleteCommand(
      [
        {
          target: parseWslUncPath(`${wslRoot}\\brain\\${wslId}`)!,
          approvedRoots: [`${wslRoot}\\brain`],
          recursive: true
        },
        {
          target: parseWslUncPath(
            `${wslRoot}\\brain\\${wslId}\\.system_generated\\logs\\transcript.jsonl`
          )!,
          approvedRoots: [`${wslRoot}\\brain\\${wslId}`],
          recursive: false,
          witnessOnly: true
        },
        {
          target: parseWslUncPath(
            `${wslRoot}\\brain\\${wslId}\\.system_generated\\logs\\chunks\\transcript`
          )!,
          approvedRoots: [`${wslRoot}\\brain\\${wslId}`],
          recursive: true,
          witnessOnly: true
        }
      ],
      parseWslUncPath
    )
    expect(wslCmd).toContain('witness file')
    expect(wslCmd).toContain('witness chunk-dir')

    if (process.platform === 'linux') {
      const asLinux = (p: string) => ({ distro: 'linux', linuxPath: p })
      const runBatch = (entries: [string, string, boolean, boolean?][]) => {
        const batch = containedBatchDeleteCommand(
          entries.map(([p, r, recursive, witnessOnly]) => ({
            target: asLinux(p),
            approvedRoots: [r],
            recursive,
            ...(witnessOnly ? { witnessOnly: true } : {})
          })),
          asLinux
        )!
        execFileSync(batch[0], batch.slice(1))
      }

      // Empty chunk dir rejects when file witness is missing.
      const emptyChunkId = 'abababab-abab-4aba-8aba-abababababab'
      const emptyChunkDir = join(
        cliHome,
        'brain',
        emptyChunkId,
        '.system_generated',
        'logs',
        'chunks',
        'transcript'
      )
      mkdirSync(emptyChunkDir, { recursive: true })
      expect(() =>
        runBatch([
          [join(cliHome, 'brain', emptyChunkId), join(cliHome, 'brain'), true],
          [transcriptOf(cliHome, emptyChunkId), join(cliHome, 'brain', emptyChunkId), false, true],
          [emptyChunkDir, join(cliHome, 'brain', emptyChunkId), true, true]
        ])
      ).toThrow()
      expect(existsSync(join(cliHome, 'brain', emptyChunkId))).toBe(true)

      // Symlinked chunk inside chunk dir rejects.
      const outside = join(root, 'outside-chunk.jsonl')
      writeFileSync(outside, '{}\n')
      symlinkSync(outside, join(emptyChunkDir, '00000000.jsonl'))
      expect(() =>
        runBatch([
          [join(cliHome, 'brain', emptyChunkId), join(cliHome, 'brain'), true],
          [emptyChunkDir, join(cliHome, 'brain', emptyChunkId), true, true]
        ])
      ).toThrow()
      expect(existsSync(join(cliHome, 'brain', emptyChunkId))).toBe(true)

      // Valid regular chunk passes when file witness is missing.
      rmSync(join(emptyChunkDir, '00000000.jsonl'))
      writeFileSync(join(emptyChunkDir, '00000001.jsonl'), '{}\n')
      runBatch([
        [join(cliHome, 'brain', emptyChunkId), join(cliHome, 'brain'), true],
        [transcriptOf(cliHome, emptyChunkId), join(cliHome, 'brain', emptyChunkId), false, true],
        [emptyChunkDir, join(cliHome, 'brain', emptyChunkId), true, true]
      ])
      expect(existsSync(join(cliHome, 'brain', emptyChunkId))).toBe(false)

      // A dot-prefixed chunk is a witness too, as it is for the local check.
      const dotChunkId = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
      const dotChunkBrain = join(cliHome, 'brain', dotChunkId)
      const dotChunkDir = join(dotChunkBrain, '.system_generated', 'logs', 'chunks', 'transcript')
      mkdirSync(dotChunkDir, { recursive: true })
      writeFileSync(join(dotChunkDir, '.00000001.jsonl'), '{}\n')
      runBatch([
        [dotChunkBrain, join(cliHome, 'brain'), true],
        [transcriptOf(cliHome, dotChunkId), dotChunkBrain, false, true],
        [dotChunkDir, dotChunkBrain, true, true]
      ])
      expect(existsSync(dotChunkBrain)).toBe(false)
    }
  })

  it.skipIf(process.platform === 'win32')(
    'rejects an invalid chunk witness even when another witness is valid',
    async () => {
      const cliHome = cliHomeOf()
      const outside = join(root, 'outside-chunk.jsonl')
      writeFileSync(outside, '{}\n')
      const chunkDirOf = (brainDir: string, kind: string) =>
        join(brainDir, '.system_generated', 'logs', 'chunks', kind)

      // 1. A valid monolithic transcript does not excuse a symlinked chunk directory.
      const idDir = '9a9a9a9a-9a9a-49a9-89a9-9a9a9a9a9a9a'
      const seededDir = seedConversation(cliHome, idDir, true)
      rmSync(seededDir.transcriptPath)
      mkdirSync(chunkDirOf(seededDir.brainDir, 'transcript_full'), { recursive: true })
      const outsideDir = join(root, 'outside-chunks')
      mkdirSync(outsideDir)
      symlinkSync(outsideDir, chunkDirOf(seededDir.brainDir, 'transcript'))
      expect(await deleteAgy(seededDir.transcriptPath, { sessionId: idDir })).toEqual(
        rejected('unexpected-target-kind')
      )
      expect([seededDir.brainDir, ...seededDir.companions].every(existsSync)).toBe(true)

      // 2. A valid first chunk does not excuse a symlinked later chunk.
      const idChunk = '9b9b9b9b-9b9b-49b9-89b9-9b9b9b9b9b9b'
      const seededChunk = seedConversation(cliHome, idChunk, false)
      rmSync(seededChunk.transcriptPath)
      const chunkDir = chunkDirOf(seededChunk.brainDir, 'transcript')
      mkdirSync(chunkDir, { recursive: true })
      writeFileSync(join(chunkDir, '00000001.jsonl'), '{}\n')
      symlinkSync(outside, join(chunkDir, '00000002.jsonl'))
      expect(await deleteAgy(seededChunk.transcriptPath, { sessionId: idChunk })).toEqual(
        rejected('unexpected-target-kind')
      )
      expect([seededChunk.brainDir, ...seededChunk.companions].every(existsSync)).toBe(true)
      expect(existsSync(outside)).toBe(true)
    }
  )
})
