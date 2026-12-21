import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { setMainHttpClient } from '../network/http-client'
import { connect } from './client'
import { createFakeNotionApi, FAKE_NOTION_TOKEN } from './fake-notion-api.test-fixture'
import { setNotionTaskMapping } from './task-mapping-store'
import { addTaskComment, splitNotionCommentText, updateTaskStatus } from './write-back'

const PAGE_ID = '11111111-1111-1111-1111-111111111111'

const schema = (pathname: string): unknown =>
  pathname.startsWith('/v1/data_sources/')
    ? {
        properties: {
          State: {
            id: 'st',
            name: 'State',
            type: 'select',
            select: { options: [{ id: 'o1', name: 'Done' }] }
          }
        }
      }
    : pathname.startsWith('/v1/pages/')
      ? {}
      : undefined

const flip = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a))

describe('Notion write-back', () => {
  let home: string
  let api: ReturnType<typeof createFakeNotionApi>

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'orca-notion-write-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plain) => flip(Buffer.from(plain)),
      decryptString: (cipher) => flip(cipher).toString(),
      describeProtectionGap: () => null
    })
    api = createFakeNotionApi({ route: schema })
    setMainHttpClient(api.client)
    await connect({ token: FAKE_NOTION_TOKEN })
    await setNotionTaskMapping({
      repoId: null,
      mapping: {
        dataSourceId: 'source-1',
        dataSourceName: 'Tasks',
        statusPropertyId: 'st',
        assigneePropertyId: null,
        priorityPropertyId: null,
        statusBuckets: { o1: 'done' }
      }
    })
  })

  afterEach(() => {
    setMainHttpClient(null)
    _resetSecretStoreForTests()
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('writes only an option that exists in the mapped status property', async () => {
    const unknown = await updateTaskStatus({ repoId: null, pageId: PAGE_ID, optionId: 'new' })
    expect(unknown.ok).toBe(false)
    expect(api.writes).toEqual([])

    const saved = await updateTaskStatus({ repoId: null, pageId: PAGE_ID, optionId: 'o1' })
    expect(saved).toEqual({ ok: true, status: { id: 'o1', name: 'Done', bucket: 'done' } })
    expect(api.writes).toEqual([{ properties: { st: { select: { id: 'o1' } } } }])
  })

  it('sends nothing to Notion while the mapping is read-only', async () => {
    await setNotionTaskMapping({
      repoId: null,
      mapping: {
        dataSourceId: 'source-1',
        dataSourceName: 'Tasks',
        statusPropertyId: 'st',
        assigneePropertyId: null,
        priorityPropertyId: null,
        readOnly: true,
        statusBuckets: { o1: 'done' }
      }
    })
    const status = await updateTaskStatus({ repoId: null, pageId: PAGE_ID, optionId: 'o1' })
    const comment = await addTaskComment({ repoId: null, pageId: PAGE_ID, body: 'hi' })
    // Clients that predate read-only mode send no repoId.
    const legacy = await addTaskComment({ pageId: PAGE_ID, body: 'hi' })
    expect([status.ok, comment.ok, legacy.ok]).toEqual([false, false, false])
    expect(api.writes).toEqual([])
  })

  it('splits long comments without cutting a surrogate pair', () => {
    const body = `${'a'.repeat(1999)}😀b`
    expect(splitNotionCommentText(body)).toEqual(['a'.repeat(1999), '😀b'])
  })
})
