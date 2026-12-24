import {
  indexedDbConnection,
  settledRequest,
  committedTransaction
} from '@/app-shell/storage/indexeddb-connection'
import type { SavedThread } from './thread-record'
const STORE = 'threads'
let connect: (() => Promise<IDBDatabase>) | undefined
// 同一窗口复用历史库连接。
function database() {
  connect ??= indexedDbConnection(indexedDB, 'orca-thread-history', 1, (db) => {
    db.createObjectStore(STORE, { keyPath: ['profile', 'key'] }).createIndex('profile', 'profile')
  })
  return connect()
}

// 读取当前配置下仍有效的会话。
export async function readHistory(profile: string): Promise<SavedThread[]> {
  const db = await database()
  const rows: (SavedThread & { retired?: boolean })[] = await settledRequest(
    db.transaction(STORE).objectStore(STORE).index('profile').getAll(profile)
  )
  return rows.filter((row) => !row.retired)
}

// 按键写入历史，避免迟写覆盖收起标记。
export async function saveChanges(profile: string, rows: SavedThread[], removed: string[]) {
  const db = await database()
  const tx = db.transaction(STORE, 'readwrite')
  const store = tx.objectStore(STORE)
  for (const [key, row] of [
    ...removed.map((key) => [key, null] as const),
    ...rows.map((row) => [row.key, row] as const)
  ]) {
    const prior = store.get([profile, key])
    prior.onsuccess = () => {
      if (prior.result?.retired && (!row?.reopenedAt || row.reopenedAt <= prior.result.retiredAt)) {
        return
      }
      if (row) {
        store.put({ ...row, profile })
      } else {
        store.delete([profile, key])
      }
    }
  }
  await committedTransaction(tx)
}

// 在激活新标签之前捕获历史行，恢复只能按原值退休。
export async function threadHistoryVersion(profile: string, workspace: string, sessionId: string) {
  const key = JSON.stringify(['local', workspace, 'chat', sessionId])
  const store = (await database()).transaction(STORE).objectStore(STORE)
  return JSON.stringify((await settledRequest(store.get([profile, key]))) ?? null)
}
// 墓碑只挡住旧帧，不能覆盖用户在别处重新打开的历史。
export async function retireThreadHistory(
  profile: string,
  workspace: string,
  sessionId: string,
  expected: string,
  operation?: string
) {
  const key = JSON.stringify(['local', workspace, 'chat', sessionId])
  const db = await database()
  const tx = db.transaction(STORE, 'readwrite')
  const done = committedTransaction(tx)
  const store = tx.objectStore(STORE)
  const prior = await settledRequest(store.get([profile, key]))
  if (JSON.stringify(prior ?? null) === expected) {
    store.put({ profile, key, retired: true, retiredAt: Date.now(), retiredBy: operation })
  } else if (!operation || prior?.retired !== true || prior.retiredBy !== operation) {
    await done
    return false
  }
  // 上次提交后窗口可能在通知前退出，同一次操作恢复时也要广播。
  await done
  window.dispatchEvent(new CustomEvent('orca-thread-retired', { detail: { profile, key } }))
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('orca-thread-retired')
    channel.postMessage({ profile, key })
    channel.close()
  }
  return true
}
