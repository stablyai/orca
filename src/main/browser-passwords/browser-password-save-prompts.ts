import { randomUUID } from 'node:crypto'
import type {
  BrowserPasswordSavePrompt,
  BrowserPasswordSavePromptEntry,
  BrowserPasswordSavePromptMode,
  BrowserPasswordSavePromptResponse,
  BrowserPasswordSavePromptResult
} from '#shared/browser/passwords/browser-passwords-types'
import { browserManager } from '../browser/guest-lifecycle/manager/browser-manager'
import type { BrowserPasswordSucceededLogin } from './browser-password-login-tracker'
import { decideBrowserPasswordSave } from './browser-password-save-decision'
import type { BrowserPasswordStore } from './browser-password-store'

export const BROWSER_PASSWORDS_RENDERER_EVENTS = {
  savePrompt: 'browserPasswords:savePrompt',
  savePromptClosed: 'browserPasswords:savePromptClosed',
  fieldFocus: 'browserPasswords:fieldFocus',
  fieldBlur: 'browserPasswords:fieldBlur'
} as const

type PendingPrompt = {
  prompt: BrowserPasswordSavePrompt
  guestId: number
  vault: BrowserPasswordStore
  password: string
  existingEntryId: string | null
  expireTimer: NodeJS.Timeout
  unsubscribeVault: () => void
}

// Chrome keeps the save offer reachable from the key icon until the user moves on; five minutes here.
const SAVE_PROMPT_TTL_MS = 5 * 60 * 1000

// Why main keeps the password: the renderer only ever learns the site, ids and usernames of an offer.
const prompts = new Map<string, PendingPrompt>()

function sameSavedEntries(
  a: readonly BrowserPasswordSavePromptEntry[] | undefined,
  b: readonly BrowserPasswordSavePromptEntry[] | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return false
  }
  const bById = new Map(b.map((entry) => [entry.id, entry.username]))
  return a.every((entry) => bById.get(entry.id) === entry.username)
}

function toSavedEntries(
  exact: readonly { id: string; username: string }[]
): BrowserPasswordSavePromptEntry[] {
  return exact.map(({ id, username }) => ({ id, username }))
}

function sendPromptToRenderer(pending: PendingPrompt): void {
  const context = browserManager.getRendererContextForGuest(pending.guestId)
  if (context && !context.renderer.isDestroyed()) {
    context.renderer.send(BROWSER_PASSWORDS_RENDERER_EVENTS.savePrompt, pending.prompt)
  }
}

function syncPromptWithVault(promptId: string, options: { forceEmit?: boolean } = {}): void {
  const pending = prompts.get(promptId)
  if (!pending) {
    return
  }
  const never = pending.vault.isNever(pending.prompt.origin)
  if (!never.ok) {
    return
  }
  if (never.value) {
    closePrompt(promptId)
    return
  }
  const matches = pending.vault.findForOrigin(pending.prompt.origin)
  if (!matches.ok) {
    return
  }
  const exact = matches.value.exact
  const keepsExistingEntry =
    pending.existingEntryId !== null &&
    exact.some(
      (entry) => entry.id === pending.existingEntryId && entry.username === pending.prompt.username
    )
  const nextExistingEntryId = keepsExistingEntry ? pending.existingEntryId : null
  const nextMode: BrowserPasswordSavePromptMode = nextExistingEntryId ? pending.prompt.mode : 'save'
  const nextUsernameEditable =
    nextMode === 'update' && pending.prompt.usernameEditable ? true : undefined
  const canEditUsername = nextMode === 'save' || Boolean(nextUsernameEditable)
  const nextSavedEntries = canEditUsername && exact.length > 0 ? toSavedEntries(exact) : undefined

  const changed =
    nextExistingEntryId !== pending.existingEntryId ||
    nextMode !== pending.prompt.mode ||
    nextUsernameEditable !== pending.prompt.usernameEditable ||
    !sameSavedEntries(nextSavedEntries, pending.prompt.savedEntries)

  if (!changed && !options.forceEmit) {
    return
  }

  pending.existingEntryId = nextExistingEntryId
  pending.prompt = {
    promptId: pending.prompt.promptId,
    browserPageId: pending.prompt.browserPageId,
    origin: pending.prompt.origin,
    username: pending.prompt.username,
    mode: nextMode,
    ...(nextExistingEntryId ? { targetEntryId: nextExistingEntryId } : {}),
    ...(nextUsernameEditable ? { usernameEditable: true } : {}),
    ...(nextSavedEntries ? { savedEntries: nextSavedEntries } : {})
  }
  sendPromptToRenderer(pending)
}

/** Offers to save or update a login that worked, returning the created prompt id if shown. */
export function offerBrowserPasswordSave(input: {
  guestId: number
  browserProfileId: string
  vault: BrowserPasswordStore
  login: BrowserPasswordSucceededLogin
}): string | null {
  const { vault, login } = input
  const password = login.capture.newPassword ?? login.capture.password
  const never = vault.isNever(login.origin)
  if (!password || !never.ok || never.value) {
    return null
  }
  const matches = vault.findForOrigin(login.origin)
  if (!matches.ok) {
    return null
  }
  const saved = matches.value.exact.flatMap((entry) => {
    const stored = vault.getPassword(entry.id)
    return stored.ok ? [{ id: entry.id, username: entry.username, password: stored.value }] : []
  })
  const decision = decideBrowserPasswordSave({
    username: login.username,
    password,
    currentPassword: login.capture.newPassword ? login.capture.password : null,
    formKind: login.capture.kind,
    saved
  })
  if (decision.kind === 'none') {
    if (decision.usedEntryId) {
      vault.markUsed(decision.usedEntryId)
    }
    return null
  }
  const context = browserManager.getRendererContextForGuest(input.guestId)
  if (!context) {
    return null
  }
  // One offer per page: a newer login replaces the one the user hasn't answered yet.
  for (const [promptId, pending] of prompts) {
    if (pending.prompt.browserPageId === context.browserPageId) {
      closePrompt(promptId)
    }
  }
  const existingEntryId = decision.kind === 'update' ? decision.entryId : null
  const inferredUpdate = decision.kind === 'update' && Boolean(decision.inferredUsername)
  const canEditUsername = decision.kind === 'save' || inferredUpdate
  const savedEntries =
    canEditUsername && matches.value.exact.length > 0
      ? toSavedEntries(matches.value.exact)
      : undefined
  const prompt: BrowserPasswordSavePrompt = {
    promptId: randomUUID(),
    browserPageId: context.browserPageId,
    origin: login.origin,
    username: decision.username,
    mode: decision.kind,
    ...(existingEntryId ? { targetEntryId: existingEntryId } : {}),
    ...(inferredUpdate ? { usernameEditable: true } : {}),
    ...(savedEntries ? { savedEntries } : {})
  }
  const unsubscribeVault = vault.subscribe((change) => {
    if (change === 'deleted') {
      closePrompt(prompt.promptId)
      return
    }
    syncPromptWithVault(prompt.promptId)
  })
  prompts.set(prompt.promptId, {
    prompt,
    guestId: input.guestId,
    vault,
    password: decision.password,
    existingEntryId,
    expireTimer: setTimeout(() => closePrompt(prompt.promptId), SAVE_PROMPT_TTL_MS),
    unsubscribeVault
  })
  context.renderer.send(BROWSER_PASSWORDS_RENDERER_EVENTS.savePrompt, prompt)
  return prompt.promptId
}

export function closeBrowserPasswordSavePrompt(promptId: string): void {
  closePrompt(promptId)
}

function closePrompt(promptId: string): void {
  const pending = prompts.get(promptId)
  if (!pending) {
    return
  }
  prompts.delete(promptId)
  clearTimeout(pending.expireTimer)
  pending.unsubscribeVault()
  const context = browserManager.getRendererContextForGuest(pending.guestId)
  if (context && !context.renderer.isDestroyed()) {
    context.renderer.send(BROWSER_PASSWORDS_RENDERER_EVENTS.savePromptClosed, { promptId })
  }
}

export function closeBrowserPasswordSavePromptsForGuest(guestId: number): void {
  for (const [promptId, pending] of prompts) {
    if (pending.guestId === guestId) {
      closePrompt(promptId)
    }
  }
}

export function respondToBrowserPasswordSavePrompt(
  response: BrowserPasswordSavePromptResponse
): BrowserPasswordSavePromptResult {
  const pending = prompts.get(response.promptId)
  if (!pending) {
    return { ok: false, reason: 'failed' }
  }
  if (response.action !== 'save') {
    closePrompt(response.promptId)
    if (response.action === 'dismiss') {
      return { ok: true }
    }
    return pending.vault.addNever(pending.prompt.origin).ok
      ? { ok: true }
      : { ok: false, reason: 'failed' }
  }
  const { vault } = pending
  const never = vault.isNever(pending.prompt.origin)
  if (!never.ok || never.value) {
    closePrompt(response.promptId)
    return { ok: false, reason: 'failed' }
  }
  const matches = vault.findForOrigin(pending.prompt.origin)
  if (!matches.ok) {
    closePrompt(response.promptId)
    return { ok: false, reason: 'failed' }
  }
  const liveExact = matches.value.exact
  const canEditUsername = pending.prompt.mode === 'save' || Boolean(pending.prompt.usernameEditable)
  const rawUsername =
    !canEditUsername || response.username === undefined
      ? pending.prompt.username
      : response.username
  // Preserve unchanged, exact saved, or update-targeted usernames verbatim; trim other edits.
  const submittedUsername =
    rawUsername === pending.prompt.username ||
    liveExact.some((entry) => entry.username === rawUsername) ||
    response.expectedMode === 'update'
      ? rawUsername
      : rawUsername.trim()
  const existingTarget =
    pending.existingEntryId && (!canEditUsername || submittedUsername === pending.prompt.username)
      ? (liveExact.find(
          (entry) =>
            entry.id === pending.existingEntryId && entry.username === pending.prompt.username
        ) ?? null)
      : null
  const matchedByUsername = existingTarget
    ? null
    : (liveExact.find((entry) => entry.username === submittedUsername) ?? null)
  const targetEntry = existingTarget ?? matchedByUsername
  const liveMode: BrowserPasswordSavePromptMode = targetEntry ? 'update' : 'save'
  const liveEntryId = targetEntry ? targetEntry.id : null
  if (response.expectedMode !== liveMode || response.expectedEntryId !== liveEntryId) {
    syncPromptWithVault(response.promptId, { forceEmit: true })
    return { ok: false, reason: 'stale' }
  }
  closePrompt(response.promptId)
  const saved = targetEntry
    ? vault.updatePassword(targetEntry.id, pending.password)
    : vault.add({
        origin: pending.prompt.origin,
        username: submittedUsername,
        password: pending.password
      })
  return saved.ok ? { ok: true } : { ok: false, reason: 'failed' }
}
