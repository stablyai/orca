// Avatar generation runs: only Use saves a generated picture. A run is canceled when its picker
// closes, when Create runs, or when a newer picture choice is made; nothing is applied in the background.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type {
  AvatarGenerationFailure,
  AvatarImageAgent,
  GeneratedAvatarImage
} from '../../../../shared/avatar-generation/avatar-generation-contract'
import { avatarPngFromBlob } from './bot-avatar-intake'
import { avatarGenerationApi, setAvatarAgentStatus } from './avatar-generation-capability-store'
import { rememberGeneratedPicture } from './generated-avatar-descriptions'
import { subscribeBotPictureEvents, type BotPictureEvent } from './bot-picture-ops'

/** The last picture made: the square 512 px PNG an upload would save, and what it was asked for. */
export type GeneratedAvatar = { png: string; description: string }

/** The picker (or its host) that asked, while it is mounted and open. */
export type AvatarRequestHost = {
  /** The picture made, offered to the picker until Use places it. */
  landed: (made: GeneratedAvatar, apply: boolean) => void
  failed: (failure: AvatarGenerationFailure, agent: AvatarImageAgent) => void
  /** Back to idle with nothing made (canceled). */
  ended: () => void
}

/** Who a picture is for, as a run starts: a bot not yet made (`key` names its picture choices in the
 *  ledger), or a bot that exists. */
export type AvatarRequestOwner = { kind: 'draft'; key: string } | { kind: 'bot'; bot: Bot }

type Owner = { kind: 'draft'; key: string } | { kind: 'bot'; ref: BotRef }

type Request = {
  id: string
  description: string
  agent: AvatarImageAgent
  owner: Owner
  eligible: boolean
  host: AvatarRequestHost | null
}

const requests = new Map<string, Request>()

function ownerKey(owner: Owner): string {
  return owner.kind === 'bot' ? botRefKey(owner.ref) : owner.key
}

function finish(request: Request): void {
  if (requests.get(request.id) === request) {
    requests.delete(request.id)
  }
}

function cancelRun(request: Request): void {
  finish(request)
  request.host?.ended()
  void avatarGenerationApi()
    ?.cancel({ requestId: request.id })
    .catch(() => {})
}

function land(request: Request, made: GeneratedAvatar): void {
  finish(request)
  if (request.host && request.eligible) {
    request.host.landed(made, true)
  }
}

function fail(request: Request, failure: AvatarGenerationFailure): void {
  if (requests.get(request.id) !== request) {
    return
  }
  finish(request)
  request.host?.failed(failure, request.agent)
}

function imageBlob(image: GeneratedAvatarImage): Blob {
  const bytes = Uint8Array.from(atob(image.base64), (char) => char.charCodeAt(0))
  return new Blob([bytes], { type: image.mimeType })
}

function onPictureEvent(event: BotPictureEvent): void {
  if (event.kind !== 'choice') {
    return
  }
  for (const request of requests.values()) {
    if (ownerKey(request.owner) !== event.key) {
      continue
    }
    request.eligible = false
    cancelRun(request)
  }
}

let unsubscribeLedger: (() => void) | null = null

/** Starts a run; the id it returns names it to the calls below. */
export function startAvatarRequest({
  description,
  agent,
  owner,
  host
}: {
  description: string
  agent: AvatarImageAgent
  owner: AvatarRequestOwner
  host: AvatarRequestHost
}): string | null {
  const api = avatarGenerationApi()
  if (!api) {
    return null
  }
  unsubscribeLedger ??= subscribeBotPictureEvents(onPictureEvent)
  const id = createNonSecureContextUuid()
  const request: Request = {
    id,
    description,
    agent,
    owner:
      owner.kind === 'bot'
        ? { kind: 'bot', ref: { hostId: owner.bot.hostId, id: owner.bot.id } }
        : owner,
    eligible: true,
    host
  }
  requests.set(id, request)
  void api.generate({ requestId: id, description, agent }).then(
    async (outcome) => {
      if (requests.get(id) !== request) {
        return
      }
      if (!outcome.ok) {
        if (outcome.error === 'canceled') {
          finish(request)
          request.host?.ended()
          return
        }
        if (outcome.error === 'signed-out') {
          setAvatarAgentStatus(agent, 'signed-out')
        }
        fail(request, outcome.error)
        return
      }
      // A run that worked proves the agent ready, whatever an older probe said.
      setAvatarAgentStatus(outcome.agent, 'ready')
      // The same square crop an upload gets, so what shows is exactly what saves.
      const png = await avatarPngFromBlob(imageBlob(outcome.image)).catch(() => null)
      if (requests.get(id) !== request) {
        return
      }
      if (!png) {
        fail(request, 'no-image')
        return
      }
      rememberGeneratedPicture(png, description)
      land(request, { png, description })
    },
    () => fail(request, 'failed')
  )
  return id
}

export function avatarRequestPending(id: string | null): boolean {
  return id !== null && requests.has(id)
}

export function cancelAvatarRequest(id: string): void {
  const request = requests.get(id)
  if (request) {
    cancelRun(request)
  }
}

/** The host that asked is going away: always cancel the run; nothing is applied in the background. */
export function releaseAvatarRequest(id: string): void {
  const request = requests.get(id)
  if (!request) {
    return
  }
  request.host = null
  cancelRun(request)
}

/** For tests: forget every run. */
export function resetAvatarRequestsForTests(): void {
  requests.clear()
  unsubscribeLedger?.()
  unsubscribeLedger = null
}
