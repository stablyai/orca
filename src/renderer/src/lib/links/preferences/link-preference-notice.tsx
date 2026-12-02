import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { BROWSER_OPEN_LINKS_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'

const LINK_PREFERENCE_NOTICE_ID = 'link-preference-notice'
const LINK_PREFERENCE_NOTICE_DURATION_MS = 9_000
let noticeRevision = 0

export type LinkPreferenceNoticeKind =
  | { kind: 'saved'; openLinksInApp: boolean }
  | { kind: 'failed' }
  | { kind: 'unknown' }

// Short outcome with its action beside it, as the toaster's inline-action notices do.
const INLINE_ACTION = { content: '!basis-0', actionButton: '!m-0 !self-center' }

// The settings slice reaches this module, so load the store only when a user asks for Settings.
export function openLinkSettings(): void {
  void import('@/store/index').then(({ useAppStore }) => {
    const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
    openSettingsPage()
    openSettingsTarget({
      pane: 'browser',
      repoId: null,
      sectionId: BROWSER_OPEN_LINKS_SETTINGS_TARGET_ID
    })
  })
}

function noticeTitle(notice: LinkPreferenceNoticeKind): string {
  if (notice.kind === 'saved') {
    return notice.openLinksInApp
      ? translate('components.link.preferences.savedOrca', 'Links will open in the Orca browser')
      : translate(
          'components.link.preferences.savedSystem',
          'Links will open in your system browser'
        )
  }
  return notice.kind === 'failed'
    ? translate('components.link.preferences.saveFailed', "Couldn't save your choice.")
    : translate(
        'components.link.preferences.saveUnknown',
        "Couldn't confirm your choice was saved."
      )
}

function observeSavedNoticeLayout(
  button: HTMLButtonElement,
  title: string,
  applyLayout: (inline: boolean) => void
): (() => void) | undefined {
  const toastElement = button.closest('[data-sonner-toast]')
  const titleElement = toastElement?.querySelector('[data-title]')
  if (!toastElement || !titleElement) {
    return
  }
  const titleStyle = getComputedStyle(titleElement)
  const gap = Number.parseFloat(getComputedStyle(toastElement).columnGap)
  const twoLines = 2 * Number.parseFloat(titleStyle.lineHeight)
  const probe = button.ownerDocument.createElement('span')
  probe.setAttribute('aria-hidden', 'true')
  probe.textContent = title
  Object.assign(probe.style, {
    position: 'absolute',
    inset: '0 auto auto 0',
    visibility: 'hidden',
    font: titleStyle.font,
    lineHeight: titleStyle.lineHeight,
    letterSpacing: titleStyle.letterSpacing,
    overflow: 'hidden',
    overflowWrap: 'normal'
  })
  toastElement.appendChild(probe)
  let toastWidth = 0
  let buttonWidth = 0
  let inlineWidth = 0
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      if (entry.target === toastElement) {
        toastWidth = entry.contentRect.width
      } else {
        buttonWidth = entry.borderBoxSize[0].inlineSize
      }
    }
    const width = Math.max(0, Math.floor(toastWidth - buttonWidth - gap))
    if (width === inlineWidth || toastElement.getAttribute('data-removed') === 'true') {
      return
    }
    inlineWidth = width
    probe.style.width = `${width}px`
    applyLayout(
      width > 0 && probe.scrollWidth <= width && probe.offsetHeight <= Math.ceil(twoLines)
    )
  })
  observer.observe(toastElement)
  observer.observe(button, { box: 'border-box' })
  return () => {
    observer.disconnect()
    probe.remove()
  }
}

/** One notice slot; showing replaces the previous notice and its timer. */
export function showLinkPreferenceNotice(notice: LinkPreferenceNoticeKind): void {
  const revision = ++noticeRevision
  const title = noticeTitle(notice)
  const saved = notice.kind === 'saved'
  let inline = !saved
  let duration = LINK_PREFERENCE_NOTICE_DURATION_MS
  const attachAction = (button: HTMLButtonElement | null) =>
    button
      ? observeSavedNoticeLayout(button, title, (nextInline) => {
          if (revision === noticeRevision && inline !== nextInline) {
            inline = nextInline
            // Update through Sonner so the stack uses the new toast height.
            show()
          }
        })
      : undefined
  // Once Sonner closes it (close button, swipe, timeout), a late blur or resize must not re-show it.
  const retire = (): void => {
    if (revision === noticeRevision) {
      noticeRevision += 1
    }
  }
  const show = (): void => {
    if (revision !== noticeRevision) {
      return
    }
    toast(title, {
      id: LINK_PREFERENCE_NOTICE_ID,
      duration,
      onDismiss: retire,
      onAutoClose: retire,
      classNames: saved
        ? { content: inline ? INLINE_ACTION.content : '!basis-full', title: 'break-words' }
        : INLINE_ACTION,
      action: (
        <Button
          ref={saved ? attachAction : undefined}
          className={saved && inline ? 'self-center' : undefined}
          size="sm"
          variant="outline"
          // Sonner pauses on hover only; keyboard focus re-shows without a deadline until focus leaves.
          onFocus={() => {
            duration = Number.POSITIVE_INFINITY
            show()
          }}
          onBlur={() => {
            duration = LINK_PREFERENCE_NOTICE_DURATION_MS
            show()
          }}
          onClick={() => {
            dismissLinkPreferenceNotice()
            openLinkSettings()
          }}
        >
          {translate('components.link.preferences.settings', 'Settings')}
        </Button>
      )
    })
  }
  show()
}

export function dismissLinkPreferenceNotice(): void {
  noticeRevision += 1
  toast.dismiss(LINK_PREFERENCE_NOTICE_ID)
}
