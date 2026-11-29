import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RotationCheckDeps } from './claude-rotation-candidates'
import {
  rotationBackupServices,
  type ClaudeKeychainSlot,
  type RotationBackupServices,
  type RotationSlotStore
} from './claude-rotation-keychain'
import type { RotationFolder } from './claude-rotation-login-meta'
import { RotationStateFiles, type RotationJournal } from './claude-rotation-state-files'

// Shared by the rotation tests: two or three account folders on an in-memory keychain.

const roots: string[] = []
/** Removes the folders `setup` and `tempRoot` made; register it with `afterEach`. */
export function removeTempRoots(): void {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
}

export function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

export const NOW = 1_800_000_000_000
export const ACCOUNT = { a: 'aaaaaaaa', b: 'bbbbbbbb', c: 'cccccccc' } as const
export type Id = keyof typeof ACCOUNT

export function login(id: Id): Record<string, unknown> {
  return {
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    expiresAt: NOW + 3_600_000,
    scopes: ['user:inference']
  }
}

export function slotOf(id: Id): ClaudeKeychainSlot {
  return { claudeAiOauth: login(id), mcpOAuth: { server: `mcp-${id}` } }
}

/** A Map-backed keychain; `crashOnWrite` makes that write (1-based) throw like a killed process. */
export function fakeKeychain(): RotationSlotStore & {
  slots: Map<string, ClaudeKeychainSlot>
  crashOnWrite: number
} {
  let writes = 0
  const store = {
    slots: new Map<string, ClaudeKeychainSlot>(),
    crashOnWrite: 0,
    read: async (service: string) => structuredClone(store.slots.get(service) ?? null),
    write: async (service: string, slot: ClaudeKeychainSlot) => {
      writes += 1
      if (writes === store.crashOnWrite) {
        throw new Error('interrupted')
      }
      store.slots.set(service, structuredClone(slot))
      return true
    },
    fits: () => true,
    remove: async (service: string) => {
      store.slots.delete(service)
    }
  }
  return store
}

/** One Orca profile; pass another profile's keychain and a service prefix to share one keychain. */
export function setup(
  ids: Id[],
  keychain = fakeKeychain(),
  prefix = 'svc-'
): {
  folders: Map<string, RotationFolder>
  keychain: ReturnType<typeof fakeKeychain>
  deps: RotationCheckDeps
  files: RotationStateFiles
} {
  const root = tempRoot('orca-claude-rotation-')
  const folders = new Map<string, RotationFolder>()
  for (const id of ids) {
    const home = join(root, id, 'home')
    mkdirSync(home, { recursive: true })
    const stateFile = join(home, '.claude.json')
    writeFileSync(
      stateFile,
      JSON.stringify({
        oauthAccount: { accountUuid: `${ACCOUNT[id]}-0000`, emailAddress: `${id}@example.test` },
        projects: { [`/work/${id}`]: {} }
      })
    )
    folders.set(id, { accountId: id, home, service: `${prefix}${id}`, stateFile })
    keychain.slots.set(`${prefix}${id}`, slotOf(id))
  }
  const files = new RotationStateFiles(join(root, 'rotation'))
  const whoami = async (token: string): Promise<string | null> =>
    Object.entries(ACCOUNT).find(([id]) => token === `access-${id}`)?.[1] ?? null
  const deps: RotationCheckDeps = {
    slots: keychain,
    files,
    whoami,
    now: () => NOW,
    sleep: async () => {},
    fetchUsage: async () => ({ status: 'failed' }),
    readSessions: async () => new Map()
  }
  return { folders, keychain, deps, files }
}

export function backupsOf(files: RotationStateFiles): RotationBackupServices {
  return rotationBackupServices(files.dir)
}

export function folder(folders: Map<string, RotationFolder>, id: Id): RotationFolder {
  const found = folders.get(id)
  if (!found) {
    throw new Error(`missing folder ${id}`)
  }
  return found
}

export const request = {
  reason: 'test',
  kind: 'over' as const,
  fromAccount: ACCOUNT.a,
  toAccount: ACCOUNT.b
}

export async function journalOf(files: RotationStateFiles): Promise<RotationJournal> {
  const journal = await files.loadJournal()
  if (!journal) {
    throw new Error('missing journal')
  }
  return journal
}
