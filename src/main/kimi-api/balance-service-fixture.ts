import { vi } from 'vitest'
import { createBalanceService } from './balance'

export const sample = (cash = 36, voucher = 6.5, total = 42.5) => ({
  code: 0,
  status: true,
  data: { cash_balance: cash, voucher_balance: voucher, available_balance: total }
})
export const marker = 'SYNTHETIC_KIMI_SECRET'
export function setup(fetch: (url: string, init?: RequestInit) => Promise<Response>) {
  let stored: { key: string; automatic: boolean; hidden?: boolean } | null = {
    key: marker,
    automatic: false
  }
  const vault = {
    read: async () => stored,
    replace: async (next: string | null, automatic = false, hidden = false) => {
      stored = next ? { key: next, automatic, hidden } : null
    }
  }
  const changed = vi.fn()
  const restart = () => createBalanceService(vault, { fetch, proxySession: () => null }, changed)
  return {
    service: restart(),
    restart,
    changed,
    vault
  }
}

export async function manualRefresh(service: ReturnType<typeof createBalanceService>) {
  return service.refresh(true, (await service.read()).preferenceRevision)
}

export async function setAutomatic(
  service: ReturnType<typeof createBalanceService>,
  enabled: boolean
) {
  return service.automatic(enabled, (await service.read()).preferenceRevision)
}
