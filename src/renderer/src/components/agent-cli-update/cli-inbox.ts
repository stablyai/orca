import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { create } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { CliInbox, CliReceipt } from '../../../../shared/updater/cli-receipts'

export const useCliInbox = create<CliInbox & { sending: Set<string> }>(() => ({
  muted: false,
  rows: [],
  announcements: [],
  sending: new Set()
}))

function apply({ rows, muted, announcements }: CliInbox) {
  const latest = new Map(rows.map((r) => [r.key, r]))
  const open = new Map<string, CliReceipt>()
  for (const row of [...useCliInbox.getState().announcements, ...announcements]) {
    const current = latest.get(row.key)
    if (current && !muted) {
      const matches =
        current.requestId === row.requestId || current.retryOfRequestId === row.requestId
      open.set(row.key, matches ? current : { ...row, disabled: 'stale' })
    }
  }
  useCliInbox.setState({ rows, muted, announcements: [...open.values()].slice(-128) })
}

const warn = (error: unknown) => console.warn('CLI inbox unavailable', error)
export function followReceipts() {
  const api = !isPairedWebClientWindow() && window.api?.agentCliAutoUpdate?.receipts
  if (!api) {
    return
  }
  let reading = false
  let dirty = false
  const read = async () => {
    dirty = true
    if (reading) {
      return
    }
    reading = true
    while (dirty) {
      dirty = false
      await api.read().then(apply).catch(warn)
    }
    reading = false
  }
  const stop = api.onUpdated(() => void read())
  void read()
  return stop
}

export async function setNoticesMuted(value: boolean) {
  try {
    await window.api.agentCliAutoUpdate.receipts.setMuted(value)
    return true
  } catch {
    toast.error(translate('agentCliUpdate.saveError', 'Could not save notice settings'))
    return false
  }
}

export async function retryReceipt({ id, key, requestId }: CliReceipt) {
  const pending = () => new Set(useCliInbox.getState().sending)
  if (pending().has(key)) {
    return
  }
  useCliInbox.setState({ sending: pending().add(key) })
  try {
    await window.api.agentCliAutoUpdate.receipts.retry(id, requestId)
  } catch {
    toast.error(translate('agentCliUpdate.unconfirmed', 'Unconfirmed'))
  } finally {
    const sending = pending()
    sending.delete(key)
    useCliInbox.setState({ sending })
  }
}
