// Avatar generation runs and the pictures they made, kept outside React: both outlive the picker that
// asked. A picture made waits here for its bot until it is used, discarded, or replaced by a newer one.
import { useSyncExternalStore } from 'react'
import { decodeBase64Bytes } from '@/lib/base64-bytes'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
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
import {
  failedForToast,
  readyForToast,
  type AvatarRequestHost,
  type AvatarRequestOwner,
  type GeneratedAvatar,
  type Owner,
  type Request
} from './avatar-generation-request-apply'

export type { AvatarRequestHost, AvatarRequestOwner, GeneratedAvatar }

const requests = new Map<string, Request>()
/** The latest picture made for each owner, until it is saved or discarded. */
const waiting = new Map<string, GeneratedAvatar>()
const listeners = new Set<() => void>()
let signedOutEpoch = 0

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function ownerKey(owner: Owner): string {
  return owner.kind === 'bot' ? botRefKey(owner.ref) : owner.key
}

function finish(request: Request): void {
  if (requests.get(request.id) === request) {
    requests.delete(request.id)
    notify()
  }
}

function cancelRun(request: Request): void {
  finish(request)
  // The face showing it goes back to rest; a cancel the face asked for has already let go of it.
  request.host?.ended()
  void avatarGenerationApi()
    ?.cancel({ requestId: request.id })
    .catch(() => {})
}

/** Keeps `made` for the owner, in place of any earlier one; null drops it. */
export function setWaitingPicture(key: string, made: GeneratedAvatar | null): void {
  if (made) {
    waiting.set(key, made)
  } else if (!waiting.delete(key)) {
    return
  }
  notify()
}

/** `png` is saved, so it no longer waits; a newer picture still does. */
export function dropSavedPicture(key: string, png: string): void {
  if (waiting.get(key)?.png === png) {
    setWaitingPicture(key, null)
  }
}

function land(request: Request, made: GeneratedAvatar): void {
  if (request.owner.kind === 'creating') {
    request.status = 'landed'
    request.made = made
    return
  }
  finish(request)
  setWaitingPicture(ownerKey(request.owner), made)
  if (request.host) {
    request.host.landed()
  } else if (request.owner.kind === 'bot') {
    readyForToast(request.owner.ref, request.owner.name)
  }
}

function fail(request: Request, failure: AvatarGenerationFailure): void {
  if (requests.get(request.id) !== request) {
    return
  }
  if (request.owner.kind === 'creating') {
    request.status = 'failed'
    request.failure = failure
    return
  }
  finish(request)
  if (request.host) {
    request.host.failed(failure, request.agent)
  } else if (request.owner.kind === 'bot') {
    failedForToast(request.owner.name)
  }
}

function imageBlob(image: GeneratedAvatarImage): Blob {
  const bytes = decodeBase64Bytes(image.base64)
  return new Blob([bytes], { type: image.mimeType })
}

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
  const id = createNonSecureContextUuid()
  const request: Request = {
    id,
    description,
    agent,
    status: 'running',
    made: null,
    failure: null,
    owner:
      owner.kind === 'bot'
        ? { kind: 'bot', ref: { hostId: owner.bot.hostId, id: owner.bot.id }, name: owner.bot.name }
        : owner,
    host
  }
  requests.set(id, request)
  notify()
  const startedRemembered = useAppStore.getState().settings?.avatarGenerationAgent
  const startedEpoch = signedOutEpoch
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
          signedOutEpoch += 1
          setAvatarAgentStatus(agent, 'signed-out')
          const store = useAppStore.getState()
          if (store.settings?.avatarGenerationAgent === agent) {
            void store.updateSettings({ avatarGenerationAgent: undefined })
          }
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
      const store = useAppStore.getState()
      const current = store.settings?.avatarGenerationAgent
      const unchanged = signedOutEpoch === startedEpoch && current === startedRemembered
      if (unchanged && store.settings && current !== outcome.agent) {
        void store.updateSettings({ avatarGenerationAgent: outcome.agent })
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
  if (request && request.status === 'running') {
    cancelRun(request)
  }
}

/** Ends every run for the bot, with or without a picker open: the agent is told to stop, a late result is
 *  ignored, and the bot keeps the picture it has. */
export function stopBotPictureGeneration(bot: BotRef): void {
  const key = botRefKey(bot)
  for (const request of Array.from(requests.values())) {
    if (request.owner.kind === 'bot' && botRefKey(request.owner.ref) === key) {
      cancelRun(request)
    }
  }
}

/** The host that asked is going away. A run for a bot not yet made ends with it; one for a bot that
 *  exists keeps going, and its picture waits for that bot. */
export function releaseAvatarRequest(id: string): void {
  const request = requests.get(id)
  if (!request) {
    return
  }
  request.host = null
  if (request.owner.kind === 'draft') {
    cancelRun(request)
  }
}

/** Hold the draft until Create settles; its picture then waits for the bot made. */
export function handOffAvatarRequest(
  id: string | null,
  target: { hostId: BotRef['hostId']; name: string }
): { created: (bot: Bot) => void; failed: () => void } | null {
  const request = id ? requests.get(id) : undefined
  if (!request || request.owner.kind !== 'draft' || request.status !== 'running') {
    return null
  }
  const draftKey = request.owner.key
  request.owner = { kind: 'creating', key: draftKey, name: target.name }
  let settled = false
  return {
    created: (bot) => {
      if (settled || requests.get(request.id) !== request) {
        return
      }
      settled = true
      request.owner = { kind: 'bot', ref: { hostId: bot.hostId, id: bot.id }, name: bot.name }
      request.host = null
      notify()
      if (request.status === 'failed') {
        finish(request)
        failedForToast(bot.name)
        return
      }
      if (request.made) {
        land(request, request.made)
      }
    },
    failed: () => {
      if (settled || requests.get(request.id) !== request) {
        return
      }
      settled = true
      // Back to the dialog, still open: the picture is placed there, and a retried Create submits it.
      request.owner = { kind: 'draft', key: draftKey }
      if (request.status === 'landed' && request.made) {
        land(request, request.made)
      } else if (request.status === 'failed' && request.failure) {
        request.status = 'running'
        fail(request, request.failure)
      }
    }
  }
}

function botRequest(key: string): Request | null {
  for (const request of requests.values()) {
    if (request.owner.kind === 'bot' && botRefKey(request.owner.ref) === key) {
      return request
    }
  }
  return null
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Whether a picture is being made for the bot, from any picker in this window, open or closed. */
export function useBotPictureGenerating(bot: BotRef): boolean {
  const key = botRefKey(bot)
  return useSyncExternalStore(subscribe, () => botRequest(key) !== null)
}

/** The bot's run, whichever picker started it; one for a bot not yet made is its dialog's own. */
export function useBotRequest(key: string): Pick<Request, 'id' | 'agent' | 'description'> | null {
  return useSyncExternalStore(subscribe, () => botRequest(key))
}

/** The picture waiting for the owner, shown by every picker for it in this window. */
export function useWaitingPicture(key: string): GeneratedAvatar | null {
  return useSyncExternalStore(subscribe, () => waiting.get(key) ?? null)
}

/** For tests: forget every run. */
export function resetAvatarRequestsForTests(): void {
  requests.clear()
  waiting.clear()
  notify()
}
