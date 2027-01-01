import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  createPairingOfferSchema,
  type PairingOffer
} from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { normalizePairingBase64 } from '#shared/remote-runtime/pairing/mobile-pairing-base64'
import { cleanPastedPairingCode } from '#shared/remote-runtime/pairing/pasted-pairing-code'
import { PAIRING_INPUT_MAX_CHARACTERS } from '#shared/remote-runtime/pairing/mobile-pairing-protocol-limits'

// Keep parsing aligned with src/shared/remote-runtime/pairing/pairing.ts; use mobile base64 APIs instead of Node Buffer,
// and skip the client-side upper-bound invite TTL check so lagging phone clocks still pair while desktop stays strict.

export function decodePairingUrl(url: string): PairingOffer | null {
  try {
    const code = extractPairingCodeFromUrl(url)
    if (!code) {
      return null
    }
    return decodePairingBase64(code)
  } catch {
    return null
  }
}

// Share custom-scheme extraction across camera, paste and external deep-link pairing.
export function extractPairingCodeFromUrl(url: string): string | null {
  if (url.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null
  }
  const trimmed = url.trim()
  const match = /^orca:\/\/([^/?#]*)([^?#]*)?/i.exec(trimmed)
  if (!match) {
    return null
  }
  const host = match[1]?.toLowerCase()
  const pathname = match[2] ?? ''
  if (host !== 'pair' || (pathname !== '' && pathname !== '/')) {
    return null
  }

  const rest = trimmed.slice(match[0].length)
  const queryIndex = rest.indexOf('?')
  if (queryIndex !== -1) {
    const query = rest.slice(queryIndex + 1).split('#')[0] ?? ''
    const params = new URLSearchParams(query)
    const code = params.get('code')
    if (code) {
      return code
    }
  }
  const hashIndex = rest.indexOf('#')
  if (hashIndex !== -1) {
    return rest.slice(hashIndex + 1) || null
  }
  return null
}

export function parsePairingCode(input: string): PairingOffer | null {
  if (input.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null
  }
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }
  try {
    if (/^orca:\/\//i.test(trimmed)) {
      return decodePairingUrl(trimmed)
    }
    return decodePairingBase64(trimmed)
  } catch {
    return null
  }
}

export function parsePastedPairingCode(input: string): PairingOffer | null {
  return parsePairingCode(cleanPastedPairingCode(input))
}

const InviteExpirySchema = lazyZodSchema(() =>
  z.object({ relay: z.object({ inviteExpiresAt: z.number() }) })
)

/** A real code whose Relay invite ran out, which `parsePairingCode` refuses like any other text. */
export function isExpiredPairingCode(input: string): boolean {
  try {
    const cleaned = cleanPastedPairingCode(input).trim()
    const code = extractPairingCodeFromUrl(cleaned) ?? cleaned
    const { data } = InviteExpirySchema.safeParse(readPairingJson(code))
    return data !== undefined && data.relay.inviteExpiresAt <= Date.now()
  } catch {
    return false
  }
}

const MobilePairingOfferSchema = lazyZodSchema(() =>
  createPairingOfferSchema(() => Date.now(), { enforceMaxInviteTtl: false })
)

function decodePairingBase64(base64url: string): PairingOffer {
  return MobilePairingOfferSchema.parse(readPairingJson(base64url))
}

function readPairingJson(base64url: string): unknown {
  // Restore desktop-stripped QR padding for runtimes that reject unpadded atob input.
  return JSON.parse(atob(normalizePairingBase64(base64url)))
}
