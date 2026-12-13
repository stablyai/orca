import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CODEBUDDY_CWD_BUCKET_LAYOUT } from '../ai-vault/scope/session-cwd-bucket-layouts'
import { discardCodeBuddyListingSession } from './codebuddy-listing-session-discard'

const tempRoots: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

function writeCodeBuddySession(
  accountHomePath: string,
  cwd: string,
  sessionId: string,
  transcriptCwd: string | null
): string {
  const bucket = CODEBUDDY_CWD_BUCKET_LAYOUT.encodeScopePrefixes(cwd)[0]
  const projectDir = join(accountHomePath, 'projects', bucket)
  mkdirSync(projectDir, { recursive: true })
  const sessionFile = join(projectDir, `${sessionId}.jsonl`)
  if (transcriptCwd !== null) {
    writeFileSync(
      sessionFile,
      `${JSON.stringify({ type: 'session', sessionId, cwd: transcriptCwd })}\n`,
      'utf8'
    )
  } else {
    writeFileSync(sessionFile, `${JSON.stringify({ type: 'session', sessionId })}\n`, 'utf8')
  }
  return sessionFile
}

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

describe('discardCodeBuddyListingSession', () => {
  const runAgent = async () => ''

  it('removes only a listing session whose transcript cwd matches the private folder', async () => {
    const accountHomePath = await makeTempDir('orca-codebuddy-home-')
    const listingCwd = await makeTempDir('orca codebuddy #1 ')
    const userCwd = await makeTempDir('orca-user-project-')

    const listingId = '11111111-2222-3333-4444-555555555555'
    const otherCwdId = '22222222-3333-4444-5555-666666666666'
    const missingCwdId = '33333333-4444-5555-6666-777777777777'

    const listing = writeCodeBuddySession(accountHomePath, listingCwd, listingId, listingCwd)
    const otherCwd = writeCodeBuddySession(accountHomePath, userCwd, otherCwdId, userCwd)
    const missingCwd = writeCodeBuddySession(accountHomePath, listingCwd, missingCwdId, null)

    for (const sessionId of [listingId, otherCwdId, missingCwdId, '../escaped', 'not-a-uuid']) {
      await discardCodeBuddyListingSession({
        sessionId,
        cwd: listingCwd,
        accountHomePath,
        runAgent
      })
    }

    expect(existsSync(listing)).toBe(false)
    expect(existsSync(otherCwd)).toBe(true)
    expect(existsSync(missingCwd)).toBe(true)
  })

  it('refuses oversized transcripts and path-traversal session ids', async () => {
    const accountHomePath = await makeTempDir('orca-codebuddy-home-')
    const listingCwd = await makeTempDir('orca-codebuddy-listing-')
    const oversizedId = '55555555-6666-7777-8888-999999999999'
    const bucket = CODEBUDDY_CWD_BUCKET_LAYOUT.encodeScopePrefixes(listingCwd)[0]
    const projectDir = join(accountHomePath, 'projects', bucket)
    mkdirSync(projectDir, { recursive: true })
    const oversized = join(projectDir, `${oversizedId}.jsonl`)
    writeFileSync(
      oversized,
      `${JSON.stringify({ type: 'session', sessionId: oversizedId, cwd: listingCwd, pad: 'x'.repeat(300 * 1024) })}\n`,
      'utf8'
    )

    await discardCodeBuddyListingSession({
      sessionId: oversizedId,
      cwd: listingCwd,
      accountHomePath,
      runAgent
    })
    await discardCodeBuddyListingSession({
      sessionId: '../outside',
      cwd: listingCwd,
      accountHomePath,
      runAgent
    })

    expect(existsSync(oversized)).toBe(true)
  })
})
