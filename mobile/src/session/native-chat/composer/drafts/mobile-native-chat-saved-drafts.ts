import { hasPrivateBody, parseBody, storedDraft } from './mobile-native-chat-stored-body'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { isStructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { isPlainRecord } from '../../../../../../src/shared/validation/plain-record'
import type { MobileNativeChatDraftAnnotation } from '../annotations/mobile-native-chat-annotations'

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
  images: readonly MobileNativeChatSavedImage[]
  files: readonly MobileNativeChatSavedFile[]
  sessionId: string | null
  clientMessageId?: string
  normalizedText: string
  baselineTailMessageId: string | null
  queuedDuringWork?: boolean
  command?: boolean
  // Set only for a queued send, so either one sends it back to the queue.
  alternate?: true
  goal?: true
  targetSelection?: StructuredAgentSessionTargetSelection
}

export type MobileNativeChatSavedTargetSelection = {
  agent: string
  options?: Readonly<Record<string, string>>
  permissionMode?: string
  modelLabel?: string
  pickedFromAgent: string
}

// A message queued while the desktop was out; it comes back paused, never sent by itself.
export type MobileNativeChatSavedQueuedSend = {
  submittedNotes?: MobileNativeChatInFlightSend['submittedNotes']
  sessionId?: string
  targetUnavailable?: boolean
  text: string
  omitFromHistory?: boolean
  alternate?: true
  goal?: true
  skills: readonly AgentJournalSkillRef[]
  skillOrigin: string | null
  images: readonly MobileNativeChatSavedImage[]
  files: readonly MobileNativeChatSavedFile[]
  targetSelection?: StructuredAgentSessionTargetSelection
}

// A group post that failed and came back to the box; sent again unchanged, it keeps this id.
export type MobileNativeChatUnconfirmedPost = {
  id: string
  text: string
  images: readonly MobileNativeChatSavedImage[]
}

export type MobileNativeChatSavedDraft = {
  // Finds the chat again when it was reopened under a new tab id.
  sessionId?: string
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
    images: parseList(send.images, parseImage),
    files: parseList(send.files, parseFile),
    sessionId: typeof send.sessionId === 'string' ? send.sessionId : null,
    ...(typeof send.clientMessageId === 'string' ? { clientMessageId: send.clientMessageId } : {}),
    normalizedText: send.normalizedText,
    baselineTailMessageId:
      typeof send.baselineTailMessageId === 'string' ? send.baselineTailMessageId : null,
    ...(send.queuedDuringWork === true ? { queuedDuringWork: true } : {}),
    ...(send.command === true ? { command: true } : {}),
    ...parseSendMode(send),
    ...(targetSelection ? { targetSelection } : {})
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
  return {
    ...body,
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

const parseUnconfirmedPost = (value: unknown): MobileNativeChatUnconfirmedPost | undefined =>
  isPlainRecord(value) && typeof value.id === 'string' && typeof value.text === 'string'
    ? { id: value.id, text: value.text, images: parseList(value.images, parseImage) }
    : undefined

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

// Drafts that would push the value past its cap stay in memory, so a refused write never leaves sent text stored.
export function fitSavedDrafts<Encoded>(
  value: unknown,
  encode: (value: unknown) => Encoded,
  fits: (encoded: Encoded) => boolean,
  omittedText: Set<string>
): Encoded {
  omittedText.clear()
  const drafts = parseSavedDrafts(value)
  const whole = encode(savedDraftsValue(drafts))
  if (drafts.size === 0 || fits(whole)) {
    return whole
  }
  const kept = new Map<string, MobileNativeChatSavedDraft>()
  // A rendered annotation batch must not displace another tab's ordinary draft.
  const ordinary = new Map<string, MobileNativeChatSavedDraft>()
  const annotated = new Map<string, MobileNativeChatSavedDraft>()
  for (const [tabId, draft] of drafts) {
    const group = hasPrivateBody(draft) ? annotated : ordinary
    group.set(tabId, draft)
  }
  for (const [tabId, draft] of [...ordinary, ...annotated]) {
    kept.set(tabId, draft)
    if (!fits(encode(savedDraftsValue(kept)))) {
      kept.delete(tabId)
      if (draft.text) {
        omittedText.add(tabId)
      }
    }
  }
  return encode(savedDraftsValue(kept))
}
