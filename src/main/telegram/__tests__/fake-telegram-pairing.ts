// Fake Managed Bots pairing endpoint store for FakeTelegramServer (burn-on-read + expiry + claim).
import { randomBytes } from 'node:crypto'
import type { ServerResponse } from 'node:http'

export function parseJsonObject(raw: Buffer): Record<string, unknown> {
  if (raw.length === 0) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw.toString('utf8'))
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed))
    }
  } catch {}
  return {}
}

export function sendJsonResponse(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

export type FakeTelegramPairingHandoff = {
  token: string
  botUsername: string
  ownerUserId: string
  ownerName?: string
  ownerUsername?: string
}

export type FakeTelegramPairingRecord = {
  pairingId: string
  suggestedUsername: string
  deepLink: string
  expiresAt: number
  status: 'pending' | 'ready' | 'expired'
  handoff?: FakeTelegramPairingHandoff
  claimed?: boolean
}

export class FakeTelegramPairingStore {
  private readonly pairings = new Map<string, FakeTelegramPairingRecord>()

  create(botName: string): FakeTelegramPairingRecord {
    const cleanName = botName.trim() || 'Scout'
    const pairingId = randomBytes(5).toString('hex')
    const slug =
      cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || 'orca'
    const suggestedUsername = `${slug.slice(0, 14)}_${pairingId}_bot`
    const deepLink = `https://t.me/newbot/OrcaSetupBot/${suggestedUsername}?name=${encodeURIComponent(cleanName)}`
    const record: FakeTelegramPairingRecord = {
      pairingId,
      suggestedUsername,
      deepLink,
      expiresAt: Date.now() + 10 * 60 * 1000,
      status: 'pending'
    }
    this.pairings.set(pairingId, record)
    return record
  }

  complete(pairingId: string, handoff: FakeTelegramPairingHandoff): void {
    const row = this.pairings.get(pairingId)
    if (!row) {
      throw new Error(`Unknown pairingId: ${pairingId}`)
    }
    if (handoff.botUsername.toLowerCase() === row.suggestedUsername.toLowerCase()) {
      row.status = 'ready'
      row.handoff = handoff
    }
  }

  expire(pairingId: string): void {
    const row = this.pairings.get(pairingId)
    if (row) {
      row.status = 'expired'
      row.expiresAt = Date.now() - 1000
    }
  }

  get(pairingId: string): FakeTelegramPairingRecord | undefined {
    return this.pairings.get(pairingId)
  }

  poll(pairingId: string): { statusCode: number; body: Record<string, unknown> } {
    const row = this.pairings.get(pairingId)
    if (!row || row.claimed) {
      return { statusCode: 404, body: { status: 'expired' } }
    }
    if (row.status === 'expired' || Date.now() > row.expiresAt) {
      row.status = 'expired'
      return { statusCode: 200, body: { status: 'expired' } }
    }
    if (row.status === 'ready' && row.handoff) {
      const handoff = row.handoff
      row.handoff = undefined
      row.claimed = true
      return { statusCode: 200, body: { status: 'ready', ...handoff } }
    }
    return { statusCode: 200, body: { status: 'pending', expiresAt: row.expiresAt } }
  }
}
