import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AiVaultBeginConversationImportParams } from '#shared/rpc-contract/ai-vault/conversation-transfer-params'
import { encodeClaudeProjectPath } from '../scanners/claude/claude-project-dir-encoding'
import { openConversationExport } from './conversation-export'
import { ConversationImports } from './conversation-import'
import { rewriteCopiedTranscript } from './conversation-transcript-rewrite'

const FROM = '11111111-1111-4111-8111-111111111111'
const TO = '22222222-2222-4222-8222-222222222222'

it('gives the copy its own id and points saved output at the copy folder', () => {
  const line = `{"sessionId":"${FROM}","text":"saved to:\\n/home/a/.claude/projects/-src/${FROM}/tool-results/b.txt","cwd":"/src"}`
  expect(
    rewriteCopiedTranscript(line, {
      fromId: FROM,
      toId: TO,
      sessionDirectory: `/home/b/.claude/projects/-dst/${TO}`
    })
  ).toBe(
    `{"sessionId":"${TO}","text":"saved to:\\n/home/b/.claude/projects/-dst/${TO}/tool-results/b.txt","cwd":"/src"}`
  )
  const windows = `{"text":"at C:\\\\Users\\\\a\\\\.claude\\\\projects\\\\C--src\\\\${FROM}\\\\tool-results"}`
  expect(
    rewriteCopiedTranscript(windows, { fromId: FROM, toId: TO, sessionDirectory: `/b/${TO}` })
  ).toBe(`{"text":"at /b/${TO}\\\\tool-results"}`)
})

it('refuses ids and file names that could leave the conversation folder', () => {
  const valid = {
    worktree: 'id:w',
    agent: 'claude',
    providerSessionId: FROM,
    files: [{ name: '', size: 1 }]
  }
  expect(AiVaultBeginConversationImportParams.safeParse(valid).success).toBe(true)
  for (const name of [
    '../x',
    '/etc/passwd',
    'tool-results/../../x',
    'tool-results/..',
    'tool-results\\x',
    'subagents/a/b',
    'memory/x'
  ]) {
    const files = [...valid.files, { name, size: 1 }]
    expect(AiVaultBeginConversationImportParams.safeParse({ ...valid, files }).success).toBe(false)
  }
  expect(
    AiVaultBeginConversationImportParams.safeParse({ ...valid, providerSessionId: '../../x' })
      .success
  ).toBe(false)
})

describe('on disk', () => {
  let root: string
  let cwd: string
  let store: string
  let bucket: string

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-transfer-')))
    cwd = join(root, 'work')
    store = join(root, 'projects')
    bucket = join(store, encodeClaudeProjectPath(cwd))
    await mkdir(cwd)
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  async function copyInto(imports: ConversationImports): Promise<{ sessionId: string }> {
    const bytes = Buffer.from(`{"sessionId":"${FROM}"}\n`)
    const { uploadId } = await imports.begin(
      { agent: 'claude', providerSessionId: FROM, files: [{ name: '', size: bytes.length }] },
      { store, cwd }
    )
    await imports.append(uploadId, 0, 0, bytes.toString('base64'))
    return imports.commit(uploadId)
  }

  it('publishes a copy and never replaces an existing conversation', async () => {
    const imports = new ConversationImports(() => TO)
    await expect(copyInto(imports)).resolves.toEqual({ sessionId: TO })
    const transcript = join(bucket, `${TO}.jsonl`)
    await expect(readFile(transcript, 'utf8')).resolves.toBe(`{"sessionId":"${TO}"}\n`)

    await writeFile(transcript, 'theirs')
    await expect(copyInto(imports)).rejects.toThrow('EEXIST')
    await expect(readFile(transcript, 'utf8')).resolves.toBe('theirs')
    await expect(readdir(bucket)).resolves.toEqual([`${TO}.jsonl`])
  })

  it.skipIf(process.platform === 'win32')('follows no planted link', async () => {
    const outside = join(root, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'secret'), 'secret')
    await mkdir(store)
    await symlink(outside, bucket)
    await expect(copyInto(new ConversationImports(() => TO))).rejects.toThrow()
    await expect(readdir(outside)).resolves.toEqual(['secret'])

    const session = join(root, 'source', FROM)
    await mkdir(join(session, 'tool-results'), { recursive: true })
    await writeFile(`${session}.jsonl`, '{}\n')
    await symlink(join(outside, 'secret'), join(session, 'tool-results', 'secret.txt'))
    await symlink(outside, join(session, 'subagents'))
    const exported = await openConversationExport('claude', FROM, `${session}.jsonl`)
    expect(exported.files).toEqual([{ name: '', size: 3 }])
  })
})
