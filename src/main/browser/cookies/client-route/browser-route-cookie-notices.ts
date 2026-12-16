import { randomUUID } from 'node:crypto'
import { webContents } from 'electron'

type Notice = {
  jarId: string
  partition: string
  rendererId: number
  hostKey?: string
  revoke: () => void
}

const notices = new Map<string, Notice>()

function dismiss(notice: Notice): void {
  notices.delete(notice.jarId)
  notice.revoke()
  try {
    webContents.fromId(notice.rendererId)?.send('browser:session:routeCookieFailure', {
      jarId: notice.jarId,
      recovered: true
    })
  } catch {
    // The renderer may have closed during recovery.
  }
}

export function replaceRouteCookieNotice(
  partition: string,
  rendererId: number,
  revoke: () => void,
  hostKey?: string
): string {
  const previous = [...notices.values()].find(
    (notice) => notice.partition === partition && notice.rendererId === rendererId
  )
  if (previous) {
    previous.revoke()
    notices.delete(previous.jarId)
  }
  if (notices.size >= 64) {
    const oldest = notices.values().next().value
    if (oldest) {
      dismiss(oldest)
    }
  }
  const jarId = previous?.jarId ?? randomUUID()
  notices.set(jarId, { jarId, partition, rendererId, revoke, hostKey })
  return jarId
}

export function dismissRouteCookieNotices(partition: string): void {
  for (const notice of notices.values()) {
    if (notice.partition === partition) {
      dismiss(notice)
    }
  }
}

export function dismissHostCookieNotices(hostKey: string): void {
  for (const notice of notices.values()) {
    if (notice.hostKey === hostKey) {
      dismiss(notice)
    }
  }
}
