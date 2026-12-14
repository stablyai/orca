import { useSyncExternalStore } from 'react'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import type { useMobileNativeChatImageUpload } from './use-mobile-native-chat-image-upload'
import { translate } from '../../../../i18n/mobile-i18n'
import { waitForRpcClientReconnected } from '../../../../transport/rpc/rpc-client-reconnect-wait'
import { createNonSecureContextUuid } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  saveMobileClipboardImageAsTempFile,
  MOBILE_CLIPBOARD_IMAGE_MAX_BASE64_CHARS,
  normalizeMobileClipboardImageBase64
} from '../../../../files/attachments/mobile-clipboard-image'
import { readPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  updateMobileNativeChatDraftInputs,
  mobileNativeChatDraftDestination,
  mobileNativeChatDraftInputScopes,
  readMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'

export type LocalImage = {
  cacheId: string
  mime: string
  length: number
  padding: number
  bytes?: string
  missing?: boolean
}
export const IMAGE_RECONNECT_MS = 20_000
const retryingImages = new Set<string>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export function useImageRetrying(id: string) {
  return useSyncExternalStore(subscribe, () => retryingImages.has(id))
}

const unpublished = new Set<LocalImage>()
const PART = 491_520
let lane = Promise.resolve()

function serial<T>(work: () => Promise<T>): Promise<T> {
  const result = lane.then(work)
  lane = result.then(
    () => {},
    () => {}
  )
  return result
}

function keys(image: LocalImage) {
  return Array.from(
    { length: Math.ceil(image.length / PART) },
    (_, i) => `chat-image-v2/${image.cacheId}/${i}`
  )
}

function writeParts(image: LocalImage, bytes?: string) {
  const store = readPageDeviceStore()
  if (!store?.available()) {
    return false
  }
  return serial(async () => {
    for (const [i, key] of keys(image).entries()) {
      const value = bytes?.slice(i * PART, (i + 1) * PART) ?? null
      const saved = await store.write('cache', [{ key, value }]).catch(() => null)
      if (bytes && !saved?.written) {
        return false
      }
    }
    return true
  })
}

export function releaseLocalImage(image?: LocalImage, keep = false) {
  if (image) {
    unpublished.delete(image)
    if (!keep && !image.bytes) {
      void writeParts(image)
    }
  }
}

export async function stageImage(data: string, mime: string): Promise<LocalImage | null> {
  const raw = normalizeMobileClipboardImageBase64(data).replace(/={1,2}$/, '')
  if (!raw || raw.length % 4 === 1) {
    return null
  }
  const bytes = raw.padEnd(Math.ceil(raw.length / 4) * 4, '=')
  const image = {
    cacheId: createNonSecureContextUuid(),
    mime,
    length: bytes.length,
    padding: bytes.length - raw.length
  }
  if (await writeParts(image, bytes)) {
    return image
  }
  void writeParts(image)
  let used = bytes.length
  for (const item of unpublished) {
    used += item.length
  }
  for (const scope of mobileNativeChatDraftInputScopes()) {
    for (const chip of readMobileNativeChatDraftInputs(scope).images) {
      used += chip.local?.bytes?.length ?? 0
    }
  }
  if (used > MOBILE_CLIPBOARD_IMAGE_MAX_BASE64_CHARS) {
    return null
  }
  const fallback = { ...image, bytes }
  unpublished.add(fallback)
  return fallback
}

// Undefined means the bridge can recover. Only a confirmed miss requires reattachment.
export async function readLocalImage(image: LocalImage): Promise<string | null | undefined> {
  if (image.bytes) {
    return image.bytes
  }
  const store = readPageDeviceStore()
  if (!store?.available()) {
    return undefined
  }
  return serial(async () => {
    const parts = keys(image)
    const chunks: string[] = []
    for (let i = 0; i < parts.length; i += 4) {
      const batch = parts.slice(i, i + 4)
      const result = await store.read('cache', batch)
      if (result.status === 'unavailable') {
        return undefined
      }
      if (result.values.length !== batch.length) {
        return null
      }
      for (const value of result.values) {
        const length = Math.min(PART, image.length - chunks.length * PART)
        const padding = chunks.length === parts.length - 1 ? image.padding : 0
        const raw = value?.replace(/={1,2}$/, '')
        if (
          !value ||
          value.length > length ||
          raw?.length !== length - padding ||
          raw.includes('=')
        ) {
          return null
        }
        chunks.push(value.padEnd(length, '='))
      }
    }
    const data = chunks.join('')
    return data.length === image.length ? data : null
  }).catch(() => undefined)
}

type Upload = Parameters<typeof useMobileNativeChatImageUpload>[0]
export async function retryImage(
  { id, local }: PendingNativeChatImage,
  owner: { readonly current: Upload | null }
) {
  const args = owner.current
  if (!args?.client || !args.scopeKey || !local || retryingImages.has(id)) {
    return
  }
  const { client, scopeKey, showToast } = args
  const destination = mobileNativeChatDraftDestination(scopeKey)
  const matches = (chip: PendingNativeChatImage) =>
    chip.id === id && chip.local?.cacheId === local.cacheId
  const current = () =>
    owner.current?.scopeKey === scopeKey &&
    owner.current.client === client &&
    destination.active &&
    destination.scope === scopeKey &&
    readMobileNativeChatDraftInputs(scopeKey).images.some(matches)
  const ready = () =>
    current() &&
    client.getState() === 'connected' &&
    (args.structuredNativeChat || !!args.activeHandleRef.current)
  const replace = (next: PendingNativeChatImage) =>
    updateMobileNativeChatDraftInputs(destination, (draft) => ({
      ...draft,
      images: draft.images.map((chip) => (matches(chip) ? next : chip))
    }))
  if (!ready()) {
    return
  }
  retryingImages.add(id)
  try {
    listeners.forEach((notify) => notify())
    const bytes = await readLocalImage(local)
    if (!ready()) {
      return
    }
    if (bytes === null) {
      replace({ id, path: '', previewUri: '', local: { ...local, missing: true } })
      showToast(translate('session.writeNotice.reattachFile', 'Remove it and attach it again.'))
      return
    }
    if (!bytes) {
      showToast(translate('chat.useImageUpload.attachFailed', 'Attach failed'))
      return
    }
    const connectionId = await args.getActiveWorktreeConnectionId()
    if (!ready()) {
      return
    }
    const path = await saveMobileClipboardImageAsTempFile(client, bytes, {
      connectionId,
      waitForReconnect: async () =>
        (await waitForRpcClientReconnected(client, IMAGE_RECONNECT_MS)) && ready()
    })
    if (current()) {
      replace({ id, path, previewUri: `data:${local.mime};base64,${bytes}` })
      releaseLocalImage(local)
    }
  } catch {
    if (current()) {
      showToast(translate('chat.useImageUpload.attachFailed', 'Attach failed'))
    }
  } finally {
    retryingImages.delete(id)
    listeners.forEach((notify) => notify())
  }
}
