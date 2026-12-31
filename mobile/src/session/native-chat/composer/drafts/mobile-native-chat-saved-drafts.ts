import { parseBody, storedDraft } from './mobile-native-chat-stored-body'
import type { AgentJournalSkillRef } from '#shared/agent-session/journal/agent-session-journal-types'
import { isStructuredAgentSessionTargetSelection } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { MobileNativeChatDraftAnnotation } from '../annotations/mobile-native-chat-annotations'
import { draftTextHash } from '../../../../drafts/durable-draft-rows'

// The saved shape of a workspace's chat drafts, `{chatDrafts: {[tabId]: draft}}`, in either store.

// Host paths only: a phone preview (data: or blob:) never outlives the page.
export type MobileNativeChatSavedImage = { path: string }
export type MobileNativeChatSavedFile = {
  name: string
  mime: string
  byteLength: number
  path: string
}

// A send whose clear was saved before its outcome was known; reopening keeps it or hands it back.
export type MobileNativeChatInFlightSend = {
  id: string
  kind: 'terminal' | 'structured'
  targetUnavailable?: boolean
  text: string
  omitFromHistory?: boolean
  submittedNotes?: readonly { id: string; updatedAt: number }[]
  legacyText?: string
  composerText?: string
  annotations?: readonly MobileNativeChatDraftAnnotation[]
  skills: readonly AgentJournalSkillRef[]
  /** The skill picked to lead the text, which may share a mode command's name. */
  skillOrigin?: string
  images: readonly MobileNativeChatSavedImage[]
  files: readonly MobileNativeChatSavedFile[]
  sessionId: string | null
  clientMessageId?: string
  normalizedText: string
  baselineTailMessageId: string | null
  queuedDuringWork?: boolean
  command?: boolean
  /** A command the chat drew as a message, such as a skill's, which its next open draws too. */
  drawn?: true
  fromOfflineQueue?: true
  alternate?: true
  goal?: true
  targetSelection?: StructuredAgentSessionTargetSelection
  /** A bot item's comment, which the item's page reads back. */
  itemComment?: Readonly<Record<string, unknown>>
}

export type MobileNativeChatSavedTargetSelection = {
  agent: string
  options?: Readonly<Record<string, string>>
  permissionMode?: string
  modelLabel?: string
  pickedFromAgent: string
}

/** Why a queued message goes only on a tap: its send didn't go through, it waited too long or its tab was closed, or an edit was left open. */
export type MobileNativeChatQueuedPause = 'failed' | 'closed' | 'edit'

// A message queued while the desktop was out.
export type MobileNativeChatSavedQueuedSend = {
  submittedNotes?: MobileNativeChatInFlightSend['submittedNotes']
  sessionId?: string
  targetUnavailable?: boolean
  text: string
  omitFromHistory?: boolean
  /** What every try is sent under, so the computer takes the message once whoever sends it. */
  clientMessageId?: string
  paused?: MobileNativeChatQueuedPause
  alternate?: true
  goal?: true
  skills: readonly AgentJournalSkillRef[]
  skillOrigin: string | null
  images: readonly MobileNativeChatSavedImage[]
  files: readonly MobileNativeChatSavedFile[]
  targetSelection?: StructuredAgentSessionTargetSelection
}

/** What tells one queued message from another, however its sending has gone. */
export const queuedWords = ({
  clientMessageId: _id,
  paused: _paused,
  ...words
}: MobileNativeChatSavedQueuedSend): string => JSON.stringify(words)

// A group post that failed and came back to the box; sent again unchanged, it keeps this id.
export type MobileNativeChatUnconfirmedPost = {
  id: string
  textHash: string
  textLength: number
  imagesHash: string
  restoredHash?: string
}

export function unconfirmedPostImagesHash(images: readonly MobileNativeChatSavedImage[]): string {
  return draftTextHash(JSON.stringify(images.map(({ path }) => path)))
}

export function createUnconfirmedPost(
  id: string,
  text: string,
  images: readonly MobileNativeChatSavedImage[],
  restoredHash?: string
): MobileNativeChatUnconfirmedPost {
  const trimmed = text.trim()
  return {
    id,
    textHash: draftTextHash(trimmed),
    textLength: trimmed.length,
    imagesHash: unconfirmedPostImagesHash(images),
    ...(restoredHash ? { restoredHash } : {})
  }
}

export type MobileNativeChatSavedDraft = {
  // Finds the chat again when it was reopened under a new tab id.
  sessionId?: string
  // Its tab is gone; it waits for the chat to be opened again.
  closedAt?: number
  text: string
  omitFromHistory?: boolean
  skills: readonly AgentJournalSkillRef[]
  skillOrigin?: string
  images: readonly MobileNativeChatSavedImage[]
  files: readonly MobileNativeChatSavedFile[]
  inFlight: readonly MobileNativeChatInFlightSend[]
  queued?: readonly MobileNativeChatSavedQueuedSend[]
  targetSelection?: MobileNativeChatSavedTargetSelection
  unconfirmedPost?: MobileNativeChatUnconfirmedPost
}

function parseList<T>(value: unknown, parse: (item: Record<string, unknown>) => T | null): T[] {
  return Array.isArray(value)
    ? value.flatMap((item) => (isPlainRecord(item) ? (parse(item) ?? []) : []))
    : []
}

const parseSkill = (skill: Record<string, unknown>): AgentJournalSkillRef | null =>
  typeof skill.name === 'string' && typeof skill.path === 'string'
    ? { name: skill.name, path: skill.path }
    : null

const parseImage = (image: Record<string, unknown>): MobileNativeChatSavedImage | null =>
  typeof image.path === 'string' && image.path !== '' ? { path: image.path } : null

const parseFile = (file: Record<string, unknown>): MobileNativeChatSavedFile | null =>
  typeof file.path === 'string' &&
  typeof file.name === 'string' &&
  typeof file.mime === 'string' &&
  typeof file.byteLength === 'number'
    ? { name: file.name, mime: file.mime, byteLength: file.byteLength, path: file.path }
    : null

function parseSendMode(
  send: Record<string, unknown>
): Pick<MobileNativeChatSavedQueuedSend, 'alternate' | 'goal'> {
  return {
    ...(send.alternate === true ? { alternate: true } : {}),
    ...(send.goal === true ? { goal: true } : {})
  }
}

function parseInFlight(send: Record<string, unknown>): MobileNativeChatInFlightSend | null {
  const body = parseBody(send)
  if (
    typeof send.id !== 'string' ||
    (send.kind !== 'terminal' && send.kind !== 'structured') ||
    !body ||
    typeof send.normalizedText !== 'string'
  ) {
    return null
  }
  const targetSelection = parseTarget(send.targetSelection)
  return {
    id: send.id,
    kind: send.kind,
    ...body,
    ...(typeof send.privateSuffix === 'string' && typeof send.text === 'string'
      ? { legacyText: send.text }
      : {}),
    ...(send.targetUnavailable === true || (send.targetSelection != null && !targetSelection)
      ? { targetUnavailable: true }
      : {}),
    skills: parseList(send.skills, parseSkill),
    ...(typeof send.skillOrigin === 'string' ? { skillOrigin: send.skillOrigin } : {}),
    images: parseList(send.images, parseImage),
    files: parseList(send.files, parseFile),
    sessionId: typeof send.sessionId === 'string' ? send.sessionId : null,
    ...(typeof send.clientMessageId === 'string' ? { clientMessageId: send.clientMessageId } : {}),
    normalizedText: send.normalizedText,
    baselineTailMessageId:
      typeof send.baselineTailMessageId === 'string' ? send.baselineTailMessageId : null,
    ...(send.queuedDuringWork === true ? { queuedDuringWork: true } : {}),
    ...(send.command === true ? { command: true } : {}),
    ...(send.drawn === true ? { drawn: true } : {}),
    ...(send.fromOfflineQueue === true ? { fromOfflineQueue: true } : {}),
    ...parseSendMode(send),
    ...(targetSelection ? { targetSelection } : {}),
    ...(isPlainRecord(send.itemComment) ? { itemComment: send.itemComment } : {})
  }
}

const parseTarget = (value: unknown): StructuredAgentSessionTargetSelection | undefined =>
  isStructuredAgentSessionTargetSelection(value)
    ? {
        agent: value.agent,
        ...(value.options && { options: { ...value.options } }),
        ...(value.permissionMode && { permissionMode: value.permissionMode })
      }
    : undefined

const parseSavedTarget = (value: unknown): MobileNativeChatSavedTargetSelection | undefined => {
  if (
    !isPlainRecord(value) ||
    typeof value.pickedFromAgent !== 'string' ||
    !value.pickedFromAgent
  ) {
    return undefined
  }
  const target = parseTarget(value)
  return target
    ? {
        ...target,
        ...(typeof value.modelLabel === 'string' &&
          value.modelLabel && { modelLabel: value.modelLabel }),
        pickedFromAgent: value.pickedFromAgent
      }
    : undefined
}

function parseQueued(send: Record<string, unknown>): MobileNativeChatSavedQueuedSend | null {
  const body = parseBody(send)
  if (!body) {
    return null
  }
  const targetSelection = parseTarget(send.targetSelection)
  const { clientMessageId, paused } = send
  return {
    ...body,
    ...(typeof clientMessageId === 'string' ? { clientMessageId } : {}),
    ...(paused === 'failed' || paused === 'closed' || paused === 'edit' ? { paused } : {}),
    ...(send.targetUnavailable === true || (send.targetSelection != null && !targetSelection)
      ? { targetUnavailable: true }
      : {}),
    ...(typeof send.sessionId === 'string' ? { sessionId: send.sessionId } : {}),
    ...parseSendMode(send),
    skills: parseList(send.skills, parseSkill),
    skillOrigin: typeof send.skillOrigin === 'string' ? send.skillOrigin : null,
    images: parseList(send.images, parseImage),
    files: parseList(send.files, parseFile),
    ...(targetSelection ? { targetSelection } : {})
  }
}

const parseUnconfirmedPost = (value: unknown): MobileNativeChatUnconfirmedPost | undefined => {
  if (!isPlainRecord(value) || typeof value.id !== 'string' || value.id === '') {
    return undefined
  }
  const restoredHash =
    typeof value.restoredHash === 'string' && value.restoredHash !== ''
      ? value.restoredHash
      : undefined
  if (
    typeof value.textHash === 'string' &&
    value.textHash !== '' &&
    typeof value.textLength === 'number' &&
    Number.isSafeInteger(value.textLength) &&
    value.textLength >= 0 &&
    typeof value.imagesHash === 'string' &&
    value.imagesHash !== ''
  ) {
    return {
      id: value.id,
      textHash: value.textHash,
      textLength: value.textLength,
      imagesHash: value.imagesHash,
      ...(restoredHash ? { restoredHash } : {})
    }
  }
  if (typeof value.text === 'string') {
    return createUnconfirmedPost(
      value.id,
      value.text,
      parseList(value.images, parseImage),
      restoredHash
    )
  }
  return undefined
}

// Anything else, including an older build's terminal drafts, reads as no drafts.
export function parseSavedDrafts(value: unknown): Map<string, MobileNativeChatSavedDraft> {
  const saved = new Map<string, MobileNativeChatSavedDraft>()
  if (!isPlainRecord(value) || !isPlainRecord(value.chatDrafts)) {
    return saved
  }
  for (const [tabId, draft] of Object.entries(value.chatDrafts)) {
    if (!isPlainRecord(draft)) {
      continue
    }
    const body = parseBody(draft)
    if (!body) {
      continue
    }
    const targetSelection = parseSavedTarget(draft.targetSelection)
    const unconfirmedPost = parseUnconfirmedPost(draft.unconfirmedPost)
    const parsed: MobileNativeChatSavedDraft = {
      ...body,
      ...(typeof draft.sessionId === 'string' ? { sessionId: draft.sessionId } : {}),
      ...(typeof draft.closedAt === 'number' ? { closedAt: draft.closedAt } : {}),
      skills: parseList(draft.skills, parseSkill),
      skillOrigin: typeof draft.skillOrigin === 'string' ? draft.skillOrigin : undefined,
      images: parseList(draft.images, parseImage),
      files: parseList(draft.files, parseFile),
      inFlight: parseList(draft.inFlight, parseInFlight),
      queued: parseList(draft.queued, parseQueued),
      ...(targetSelection ? { targetSelection } : {}),
      ...(unconfirmedPost ? { unconfirmedPost } : {})
    }
    if (isSavedDraftKept(parsed)) {
      saved.set(tabId, parsed)
    }
  }
  return saved
}

export function isSavedDraftKept(draft: MobileNativeChatSavedDraft): boolean {
  return (
    draft.text !== '' ||
    draft.images.length > 0 ||
    draft.files.length > 0 ||
    draft.inFlight.length > 0 ||
    (draft.queued?.length ?? 0) > 0 ||
    draft.targetSelection !== undefined
  )
}

export function buildMobileNativeChatSavedDraft(input: {
  text: string
  omitFromHistory?: boolean
  skills: readonly AgentJournalSkillRef[]
  skillOrigin?: string
  images: readonly { readonly path: string }[]
  files: readonly MobileNativeChatSavedFile[]
  inFlight: readonly MobileNativeChatInFlightSend[]
  queued: readonly MobileNativeChatSavedQueuedSend[]
  targetSelection?: MobileNativeChatSavedTargetSelection
  unconfirmedPost?: MobileNativeChatUnconfirmedPost
}): MobileNativeChatSavedDraft | null {
  // Chips riding a send are saved with it, not twice; annotations persist in their own slot.
  const sending = new Set(
    input.inFlight.flatMap((send) => [...send.images, ...send.files]).map((chip) => chip.path)
  )
  const inFlight = input.inFlight.map(({ annotations, composerText: _composerText, ...send }) =>
    annotations?.length ? { ...send, omitFromHistory: true } : send
  )
  const draft: MobileNativeChatSavedDraft = {
    text: input.text,
    ...(input.omitFromHistory || /^> /m.test(input.text)
      ? { omitFromHistory: !!input.omitFromHistory }
      : {}),
    skills: input.text === '' ? [] : input.skills,
    skillOrigin: input.text === '' ? undefined : input.skillOrigin,
    images: input.images.flatMap(({ path }) => (!path || sending.has(path) ? [] : [{ path }])),
    files: input.files.filter((file) => !sending.has(file.path)),
    inFlight,
    queued: input.queued,
    ...(input.targetSelection ? { targetSelection: input.targetSelection } : {}),
    ...(input.unconfirmedPost ? { unconfirmedPost: input.unconfirmedPost } : {})
  }
  return isSavedDraftKept(draft) ? draft : null
}

export function savedDraftsValue(drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>): unknown {
  return drafts.size === 0
    ? null
    : { chatDrafts: Object.fromEntries([...drafts].map(([id, draft]) => [id, storedDraft(draft)])) }
}
