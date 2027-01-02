import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import {
  attachBrowserPasswordPickerKeyboard,
  type BrowserPasswordPickerState
} from './browser-password-picker-keyboard'
import { randomUUID } from 'node:crypto'
import {
  BROWSER_PASSWORDS_GUEST_CHANNELS,
  BROWSER_PASSWORDS_TO_GUEST_CHANNELS,
  USERNAME_PICKER_PREFIX,
  type BrowserPasswordFieldBlurEvent,
  type BrowserPasswordFieldFocusEvent,
  type BrowserPasswordFillOutcome,
  type BrowserPasswordFillRequest,
  type BrowserPasswordGuestEnable,
  type BrowserPasswordGuestFieldFocused
} from '../../shared/browser/passwords/browser-passwords-types'
import { browserManager } from '../browser/guest-lifecycle/manager/browser-manager'
import { BrowserPasswordGuestFills } from './browser-password-guest-fills'
import { BrowserPasswordLoginTracker } from './browser-password-login-tracker'
import { browserPasswordSuggestions, toBrowserPasswordOrigin } from './browser-password-origin'
import {
  BROWSER_PASSWORDS_RENDERER_EVENTS,
  closeBrowserPasswordSavePrompt,
  closeBrowserPasswordSavePromptsForGuest,
  offerBrowserPasswordSave
} from './browser-password-save-prompts'
import {
  browserPasswordSettings,
  browserPasswordVaultForGuest as vaultForGuest
} from './browser-password-vault-access'
import {
  readBrowserPasswordCapture,
  readBrowserPasswordFieldFocused,
  readBrowserPasswordFillResult,
  readBrowserPasswordFormSummaries,
  readBrowserPasswordNavigationInput,
  readBrowserPasswordPickedUsername,
  readBrowserPasswordSubmitted,
  readBrowserPasswordToken
} from '#shared/browser/passwords/browser-password-guest-payloads'

type GuestState = BrowserPasswordPickerState & {
  guest: WebContents
  tracker: BrowserPasswordLoginTracker
  fills: BrowserPasswordGuestFills
}

const guests = new Map<number, GuestState>()
let guestHandlersInstalled = false

/** Starts password detection for a browsing guest; documents opt in on every dom-ready. */
export function attachBrowserPasswordGuest(guest: WebContents, domReadyAlreadyFired = false): void {
  installGuestHandlers()
  if (guests.has(guest.id)) {
    return
  }
  let lastOfferedPromptId: string | null = null
  const state: GuestState = {
    guest,
    fills: new BrowserPasswordGuestFills(),
    tracker: new BrowserPasswordLoginTracker({
      onLoginSucceeded: (login) => {
        const target = vaultForGuest(guest)
        lastOfferedPromptId =
          target && browserPasswordSettings().offerToSave
            ? offerBrowserPasswordSave({ guestId: guest.id, ...target, login })
            : null
      },
      onLoginRetracted: () => {
        if (lastOfferedPromptId) {
          closeBrowserPasswordSavePrompt(lastOfferedPromptId)
          lastOfferedPromptId = null
        }
      },
      schedule: (delayMs, run) => {
        const timer = setTimeout(run, delayMs)
        return () => clearTimeout(timer)
      },
      now: Date.now
    }),
    focusedField: null,
    pickerFocusTransfer: false
  }
  guests.set(guest.id, state)

  attachBrowserPasswordPickerKeyboard(guest, state)
  const onDomReady = (): void => {
    state.tracker.documentReady()
    if (vaultForGuest(guest)) {
      const enable: BrowserPasswordGuestEnable = { reportPageForms: state.tracker.wantsPageForms() }
      guest.send(BROWSER_PASSWORDS_TO_GUEST_CHANNELS.enable, enable)
    }
  }
  guest.on('dom-ready', onDomReady)
  if (domReadyAlreadyFired) {
    onDomReady()
  }
  guest.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) {
      return
    }
    clearFocus(state)
    // Address-bar, back/forward and Orca reloads carry no initiating frame; page navigations do.
    state.tracker.navigationStarted(details.initiator != null, details.url)
  })
  guest.on('did-fail-load', (_e, _c, _d, _u, isMain) => {
    if (isMain) {
      state.tracker.navigationFailed()
    }
  })
  guest.on('did-navigate', (_e, _u, code) => {
    state.fills.clear()
    state.tracker.navigated(code)
  })
  guest.once('destroyed', () => {
    state.fills.clear()
    state.tracker.dispose()
    guests.delete(guest.id)
    closeBrowserPasswordSavePromptsForGuest(guest.id)
  })
}

/** The guest state for a message only if it came from that guest's top frame, with its origin. */
function guestMessageContext(event: IpcMainEvent): { state: GuestState; origin: string } | null {
  const state = guests.get(event.sender.id)
  const frame = event.senderFrame
  if (!state || !frame || frame !== state.guest.mainFrame || !vaultForGuest(state.guest)) {
    return null
  }
  // Why the frame's committed origin and never the payload: a page can claim any site it likes.
  const origin = toBrowserPasswordOrigin(frame.origin)
  return origin ? { state, origin } : null
}

function installGuestHandlers(): void {
  if (guestHandlersInstalled) {
    return
  }
  guestHandlersInstalled = true
  const channels = BROWSER_PASSWORDS_GUEST_CHANNELS
  const onGuest = <T>(
    channel: string,
    read: (payload: unknown) => T | null,
    handle: (context: { state: GuestState; origin: string }, value: T) => void
  ): void => {
    ipcMain.on(channel, (event, payload: unknown) => {
      const context = guestMessageContext(event)
      const value = read(payload)
      if (context && value) {
        handle(context, value)
      }
    })
  }
  onGuest(channels.typed, readBrowserPasswordCapture, (ctx, capture) =>
    ctx.state.tracker.typed(ctx.origin, capture)
  )
  onGuest(
    channels.navigationInput,
    readBrowserPasswordNavigationInput,
    (ctx, { username, action, formSignature }) =>
      ctx.state.tracker.navigationInput(ctx.origin, username, action, formSignature)
  )
  onGuest(channels.submitted, readBrowserPasswordSubmitted, (ctx, submitted) =>
    ctx.state.tracker.submitted(ctx.origin, submitted, ctx.state.guest.isLoadingMainFrame())
  )
  const readSig = (payload: unknown): string | null =>
    readBrowserPasswordToken(payload, 'formSignature')
  onGuest(channels.retryNavigation, readSig, (ctx, sig) => ctx.state.tracker.retryNavigation(sig))
  onGuest(channels.formGone, readSig, (ctx, sig) => ctx.state.tracker.formGone(sig))
  onGuest(channels.formReturned, readSig, (ctx, sig) => ctx.state.tracker.formReturned(sig))
  onGuest(channels.pageForms, readBrowserPasswordFormSummaries, (ctx, forms) =>
    ctx.state.tracker.pageForms(forms)
  )
  onGuest(channels.fieldFocused, readBrowserPasswordFieldFocused, (ctx, focused) =>
    showSuggestions(ctx.state, ctx.origin, focused)
  )
  ipcMain.on(channels.fieldBlurred, (event, payload: unknown) => {
    const context = guestMessageContext(event)
    const fieldToken = readBrowserPasswordToken(payload, 'fieldToken')
    if (context && fieldToken && context.state.focusedField?.fieldToken === fieldToken) {
      if (
        context.state.pickerFocusTransfer &&
        readBrowserPasswordToken(payload, 'reason') === 'focusout'
      ) {
        context.state.pickerFocusTransfer = false
        return
      }
      clearFocus(context.state)
    }
  })
  onGuest(
    channels.usernamePicked,
    readBrowserPasswordPickedUsername,
    (ctx, { requestId, matches }) => {
      const username = ctx.state.fills.pick(requestId, matches)
      if (username !== undefined) {
        ctx.state.tracker.pickedUsername(ctx.origin, username)
      }
    }
  )
  onGuest(channels.fillResult, readBrowserPasswordFillResult, (ctx, result) =>
    ctx.state.fills.finish(result)
  )
}

function showSuggestions(
  state: GuestState,
  origin: string,
  focused: BrowserPasswordGuestFieldFocused
): void {
  // No password generation in v1, so a new-password field has nothing to offer.
  if (
    focused.role === 'new-password' ||
    (focused.fieldToken.startsWith(USERNAME_PICKER_PREFIX) &&
      !state.tracker.canPickUsername(origin))
  ) {
    return
  }
  const matches = vaultForGuest(state.guest)?.vault.findForOrigin(origin)
  if (!matches?.ok) {
    return
  }
  const suggestions = browserPasswordSuggestions(matches.value, focused.fieldToken)
  if (suggestions.length === 0) {
    return
  }
  const context = browserManager.getRendererContextForGuest(state.guest.id)
  if (!context) {
    return
  }
  const payload: BrowserPasswordFieldFocusEvent = {
    browserPageId: context.browserPageId,
    fieldToken: focused.fieldToken,
    role: focused.role,
    rect: focused.rect,
    viewportWidth: focused.viewportWidth,
    suggestions
  }
  state.focusedField = payload
  state.pickerFocusTransfer = false
  context.renderer.send(BROWSER_PASSWORDS_RENDERER_EVENTS.fieldFocus, payload)
}

function clearFocus(state: GuestState): void {
  const fieldToken = state.focusedField?.fieldToken
  if (!fieldToken) {
    return
  }
  state.focusedField = null
  state.pickerFocusTransfer = false
  const context = browserManager.getRendererContextForGuest(state.guest.id)
  if (context) {
    const payload: BrowserPasswordFieldBlurEvent = {
      browserPageId: context.browserPageId,
      fieldToken
    }
    context.renderer.send(BROWSER_PASSWORDS_RENDERER_EVENTS.fieldBlur, payload)
  }
}

/** Fills one saved login into the field the user picked it for, after Orca's own UI was clicked. */
export async function fillBrowserPassword(input: {
  browserPageId: string
  fieldToken: string
  entryId: string
}): Promise<BrowserPasswordFillOutcome> {
  const guestId = browserManager.getGuestWebContentsId(input.browserPageId)
  const state = guestId === null ? undefined : guests.get(guestId)
  const target = state ? vaultForGuest(state.guest) : null
  if (!state || !target || state.guest.isDestroyed()) {
    return { ok: false, reason: 'unavailable' }
  }
  // Why recheck now: the page may have navigated between showing the list and the click.
  const frame = state.guest.mainFrame
  const origin = toBrowserPasswordOrigin(frame.origin)
  const matches = origin ? target.vault.findForOrigin(origin) : null
  const entry = matches?.ok
    ? [...matches.value.exact, ...matches.value.sameSite].find((item) => item.id === input.entryId)
    : undefined
  const pickerOnly = input.fieldToken.startsWith(USERNAME_PICKER_PREFIX)
  if (!origin || !entry || (pickerOnly && !entry.username)) {
    return { ok: false, reason: 'unavailable' }
  }
  const { confirmBrowserPasswordFill } = await import('./browser-password-reauth')
  if (!(await confirmBrowserPasswordFill())) {
    return { ok: false, reason: 'unavailable' }
  }
  // Why again after Touch ID: the page can navigate while the prompt is up, and the password must
  // reach only the frame and origin it was matched for, never whatever document replaced it.
  if (
    state.guest.isDestroyed() ||
    frame.isDestroyed() ||
    frame.detached ||
    frame !== state.guest.mainFrame ||
    toBrowserPasswordOrigin(frame.origin) !== origin ||
    (pickerOnly && !state.tracker.canPickUsername(origin))
  ) {
    return { ok: false, reason: 'unavailable' }
  }
  const password = pickerOnly ? null : target.vault.getPassword(entry.id)
  if (password && !password.ok) {
    return { ok: false, reason: 'unavailable' }
  }
  const request: BrowserPasswordFillRequest = {
    requestId: randomUUID(),
    fieldToken: input.fieldToken,
    username: entry.username || null,
    password: password?.value ?? null
  }
  const result = await state.fills.send(frame, request, () =>
    state.tracker.pickedUsername(origin, null)
  )
  if (result.ok) {
    target.vault.markUsed(entry.id)
  }
  return result
}
