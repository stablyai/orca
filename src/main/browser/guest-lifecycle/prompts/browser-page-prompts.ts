import { randomUUID } from 'node:crypto'

import type {
  BrowserPagePromptAnswer,
  BrowserPagePromptDetails,
  BrowserPagePromptKind,
  BrowserPagePromptRequest,
  BrowserPagePromptResponse,
  BrowserPagePromptResult,
  BrowserStreamedPagePromptKind
} from '../../../../shared/browser/prompts/browser-page-prompt'
import { BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN } from '../../../../shared/browser/site-settings/browser-site-permission'
import { isBrowserPagePromptQuiet, quietBrowserPagePrompts } from './browser-page-prompt-quiet'
import {
  closeStreamedBrowserPagePrompt,
  closeWindowBrowserPagePrompt,
  holdWindowBrowserPagePrompt,
  onceBrowserPagePromptDetails,
  mayAnswerStreamedBrowserPagePrompt,
  showStreamedBrowserPagePrompt
} from './browser-page-prompt-viewers'

export const BROWSER_PAGE_PROMPT_TIMEOUT_MS = 120_000

// New tabs may prompt before registration; a null target means no local window.
export type BrowserPagePromptTarget =
  | { browserPageId: string; renderer: Electron.WebContents; standaloneWindow?: boolean }
  | 'awaiting-registration'
  /** A server page with no window: the devices streaming it ask on their own screens. */
  | 'stream-viewers'

type SettlePrompt<A> = (answer: A | null) => void | 'failed' | Promise<void | 'failed'>

type PendingPrompt = {
  kind: BrowserPagePromptKind
  coalesceKey: string | undefined
  requester: Electron.WebContents
  /** Null until the tab registers its window. */
  browserPageId: string | null
  /** True for standalone popup windows whose visibility is independent of the opener tab. */
  standaloneWindow: boolean
  renderer: Electron.WebContents | null
  /** Asked on the devices streaming the requester instead of a window. */
  streamed: boolean
  details: () => unknown
  parseAnswer: (value: unknown) => unknown
  settles: ((value: unknown) => ReturnType<SettlePrompt<unknown>>)[]
  timer: ReturnType<typeof setTimeout> | undefined
  unwatch: (() => void)[]
}

/** Only prompting schedules settle; refused and no-window leave settlement to the caller. */
export type BrowserPagePromptOpening = 'prompting' | 'refused' | 'no-window'

const pendingPrompts = new Map<string, PendingPrompt>()

/** Whether this process raised the prompt, so only its answer here can settle it. */
export function holdsBrowserPagePrompt(requestId: string): boolean {
  return pendingPrompts.has(requestId)
}

export function browserPagePromptOrigin(rawUrl: string | null): string | null {
  if (!rawUrl) {
    return null
  }
  try {
    const { origin } = new URL(rawUrl)
    return origin === 'null' ? null : origin
  } catch {
    return null
  }
}

/** Returns null for opaque sites; local files share one permission origin. */
export function browserSitePermissionOrigin(rawUrl: string | null): string | null {
  return rawUrl?.startsWith('file:')
    ? BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN
    : browserPagePromptOrigin(rawUrl)
}

function takePending(requestId: string): PendingPrompt | null {
  const pending = pendingPrompts.get(requestId)
  if (!pending) {
    return null
  }
  clearTimeout(pending.timer)
  for (const unwatch of pending.unwatch) {
    unwatch()
  }
  pendingPrompts.delete(requestId)
  closeStreamedBrowserPagePrompt(requestId)
  return pending
}

function bindSettle<A>(
  parseAnswer: (value: unknown) => A | undefined,
  settle: SettlePrompt<A>
): PendingPrompt['settles'][number] {
  return (value) => settle(value === null ? null : (parseAnswer(value) ?? null))
}

async function runSettles(pending: PendingPrompt, answer: unknown): Promise<'answered' | 'failed'> {
  const results = await Promise.all(
    pending.settles.map(async (settle) => {
      try {
        return await settle(answer)
      } catch (error) {
        console.warn(`[browser] ${pending.kind} prompt answer failed:`, error)
        return 'failed'
      }
    })
  )
  return results.includes('failed') ? 'failed' : 'answered'
}

function closePrompt(requestId: string, quiet: boolean): void {
  const pending = takePending(requestId)
  if (!pending) {
    return
  }
  closeWindowBrowserPagePrompt(pending.renderer, requestId)
  if (quiet) {
    quietBrowserPagePrompts(pending.requester)
  }
  void runSettles(pending, null)
}

function closeWhenGone(
  requestId: string,
  contents: Electron.WebContents,
  { orNavigates }: { orNavigates: boolean }
): () => void {
  const close = (): void => closePrompt(requestId, false)
  contents.on('destroyed', close)
  contents.on('render-process-gone', close)
  if (orNavigates) {
    contents.on('did-navigate', close)
  }
  return () => {
    try {
      contents.off('destroyed', close)
      contents.off('render-process-gone', close)
      contents.off('did-navigate', close)
    } catch {
      // Contents may already be destroyed.
    }
  }
}

function showPrompt(
  requestId: string,
  pending: PendingPrompt,
  context: { browserPageId: string; renderer: Electron.WebContents; standaloneWindow?: boolean }
): boolean {
  pending.browserPageId = context.browserPageId
  pending.standaloneWindow = context.standaloneWindow === true
  pending.renderer = context.renderer
  pending.unwatch.push(closeWhenGone(requestId, context.renderer, { orNavigates: false }))
  try {
    context.renderer.send('browser:page-prompt-requested', {
      requestId,
      ...(pending.standaloneWindow ? {} : { browserPageId: context.browserPageId }),
      kind: pending.kind,
      details: pending.details()
    })
    return true
  } catch {
    return false
  }
}

// Requests share a prompt only when requester, kind and an explicit coalescing key match.
export function openBrowserPagePrompt<K extends BrowserPagePromptKind>(args: {
  kind: K
  requester: Electron.WebContents
  target: BrowserPagePromptTarget | null
  details: () => BrowserPagePromptDetails<K>
  coalesceKey?: string
  /** For the page's own dialogs: no timeout, and asked even when other prompts are open or quieted. */
  waitsForAnswer?: boolean
  parseAnswer: (value: unknown) => BrowserPagePromptAnswer<K> | undefined
  settle: SettlePrompt<BrowserPagePromptAnswer<K>>
}): BrowserPagePromptOpening {
  const { requester, target } = args
  // Streams carry the page's JavaScript dialogs as their own `dialog` event.
  const streamed = target === 'stream-viewers'
  if (!target || (streamed && args.kind === 'javascript-dialog') || requester.isDestroyed()) {
    return 'no-window'
  }
  const context = typeof target === 'object' ? target : null
  if (context?.renderer.isDestroyed()) {
    return 'no-window'
  }
  if (!args.waitsForAnswer && isBrowserPagePromptQuiet(requester)) {
    return 'refused'
  }
  if (!args.waitsForAnswer) {
    for (const pending of pendingPrompts.values()) {
      const samePage =
        pending.requester.id === requester.id ||
        (!pending.standaloneWindow &&
          context !== null &&
          !context.standaloneWindow &&
          pending.browserPageId === context.browserPageId)
      if (!samePage) {
        continue
      }
      if (
        args.coalesceKey !== undefined &&
        pending.requester.id === requester.id &&
        pending.kind === args.kind &&
        pending.coalesceKey === args.coalesceKey
      ) {
        pending.settles.push(bindSettle(args.parseAnswer, args.settle))
        return 'prompting'
      }
      return 'refused'
    }
  }
  const requestId = randomUUID()
  const pending: PendingPrompt = {
    kind: args.kind,
    coalesceKey: args.coalesceKey,
    requester,
    browserPageId: null,
    standaloneWindow: false,
    renderer: null,
    streamed,
    details: onceBrowserPagePromptDetails(args.details),
    parseAnswer: args.parseAnswer,
    settles: [bindSettle(args.parseAnswer, args.settle)],
    timer: args.waitsForAnswer
      ? undefined
      : setTimeout(() => closePrompt(requestId, true), BROWSER_PAGE_PROMPT_TIMEOUT_MS),
    unwatch: [closeWhenGone(requestId, requester, { orNavigates: true })]
  }
  pendingPrompts.set(requestId, pending)
  const toViewer = (): BrowserPagePromptRequest<BrowserStreamedPagePromptKind> =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: details() is typed by kind, and javascript-dialog never streams.
    ({
      requestId,
      kind: args.kind,
      details: pending.details()
    }) as BrowserPagePromptRequest<BrowserStreamedPagePromptKind>
  // A windowed page also asks its streaming client (a relayed WSL host's page), except what
  // only this desktop can act on: the page's own dialogs and launching an app here.
  const toViewers = streamed
    ? showStreamedBrowserPagePrompt(requester.id, toViewer())
    : args.kind !== 'javascript-dialog' &&
      args.kind !== 'external-app' &&
      holdWindowBrowserPagePrompt(requester.id, requestId, args.kind, toViewer)
  const shown = streamed
    ? toViewers
    : !context || showPrompt(requestId, pending, context) || toViewers
  if (!shown) {
    takePending(requestId)
    return 'no-window'
  }
  return 'prompting'
}

export function showBrowserPagePromptsAwaitingRegistration(
  guestWebContentsId: number,
  context: { browserPageId: string; renderer: Electron.WebContents } | null
): void {
  for (const [requestId, pending] of pendingPrompts) {
    if (pending.renderer || pending.streamed || pending.requester.id !== guestWebContentsId) {
      continue
    }
    if (!context || context.renderer.isDestroyed() || !showPrompt(requestId, pending, context)) {
      closePrompt(requestId, false)
    }
  }
}

export async function respondToBrowserPagePrompt(
  sender: Electron.WebContents,
  response: BrowserPagePromptResponse
): Promise<BrowserPagePromptResult> {
  if (!response || typeof response.requestId !== 'string') {
    return 'rejected'
  }
  const pending = pendingPrompts.get(response.requestId)
  if (!pending || pending.renderer?.id !== sender.id) {
    return 'rejected'
  }
  return answerPending(response, pending)
}

/** A streaming device's answer, accepted only from a device streaming the page that asked. */
export async function respondToStreamedBrowserPagePrompt(
  pairedDeviceId: string | undefined,
  response: BrowserPagePromptResponse,
  options?: { isBotShare?: boolean }
): Promise<BrowserPagePromptResult> {
  const pending = pendingPrompts.get(response.requestId)
  if (
    !pending ||
    !mayAnswerStreamedBrowserPagePrompt(response.requestId, pairedDeviceId, options)
  ) {
    return 'rejected'
  }
  return answerPending(response, pending)
}

async function answerPending(
  response: BrowserPagePromptResponse,
  pending: PendingPrompt
): Promise<BrowserPagePromptResult> {
  const answer = response.answer === null ? null : pending.parseAnswer(response.answer)
  if (answer === undefined) {
    return 'rejected'
  }
  takePending(response.requestId)
  closeWindowBrowserPagePrompt(pending.renderer, response.requestId)
  if (answer === null) {
    quietBrowserPagePrompts(pending.requester)
  }
  return runSettles(pending, response.answer)
}

/** Closes a page's prompts of one kind that were answered some other way. */
export function closeBrowserPagePrompts(
  requester: Electron.WebContents,
  kind: BrowserPagePromptKind
): void {
  for (const [requestId, pending] of pendingPrompts) {
    if (pending.requester === requester && pending.kind === kind) {
      closePrompt(requestId, false)
    }
  }
}

export function cancelBrowserPagePrompts(browserPageId: string): void {
  for (const [requestId, pending] of pendingPrompts) {
    if (pending.browserPageId === browserPageId) {
      closePrompt(requestId, false)
    }
  }
}
