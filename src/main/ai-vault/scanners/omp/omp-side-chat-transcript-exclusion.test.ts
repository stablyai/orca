import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { OMP_SIDE_CHAT_DIR_NAME } from '../../../../shared/agent-launch/side-chat/omp-side-chat-session'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { isolatedScanRoots, jsonLines } from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'

const PARENT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-111111111111'
const SIDE_ID = 'eeeeeeee-ffff-4aaa-8bbb-333333333333'

let root: string | null = null

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = null
  }
})

function transcript(id: string): string {
  return jsonLines([
    { type: 'session', version: 3, id, cwd: '/repo/app', timestamp: '2026-05-01T10:00:00.000Z' },
    {
      type: 'message',
      timestamp: '2026-05-01T10:00:01.000Z',
      message: { role: 'user', content: 'Hello' }
    }
  ])
}

it('keeps an ephemeral omp side chat out of AI Vault and session lookups', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-omp-side-chat-'))
  const roots = isolatedScanRoots(root)
  const workspaceDir = join(roots.ompSessionsDir, 'home-app-85dfa2f0')
  const sideChatDir = join(workspaceDir, OMP_SIDE_CHAT_DIR_NAME, 'side-chat-1')
  await mkdir(sideChatDir, { recursive: true })
  const parentPath = join(workspaceDir, `2026-05-01T10-00-00-000Z_${PARENT_ID}.jsonl`)
  await writeFile(parentPath, transcript(PARENT_ID))
  await writeFile(
    join(sideChatDir, `2026-05-01T11-00-00-000Z_${SIDE_ID}.jsonl`),
    transcript(SIDE_ID)
  )

  const scanned = await scanAiVaultSessions({ ...roots, platform: 'darwin' })
  expect(scanned.sessions.map((entry) => entry.sessionId)).toEqual([PARENT_ID])

  const lookup = { ompSessionsDir: roots.ompSessionsDir }
  await expect(resolveSessionFilePath('omp', SIDE_ID, lookup)).resolves.toBeNull()
  await expect(resolveSessionFilePath('omp', PARENT_ID, lookup)).resolves.toBe(parentPath)
})
