import type { ReactNode } from 'react'
import { NoticeCloseButton } from '../../ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import './update-card.css'

/** Muted text with a faint underline, so it reads as a link before hover. */
export function UpdateCardLink(
  props: Omit<React.ComponentProps<'button'>, 'type' | 'className'>
): React.JSX.Element {
  return (
    <button
      type="button"
      className="cursor-pointer rounded-sm underline decoration-current/40 underline-offset-3 outline-none hover:text-foreground hover:decoration-current focus-visible:ring-[3px] focus-visible:ring-ring/50"
      {...props}
    />
  )
}

export function ReleaseNotesLink({ url }: { url: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <UpdateCardLink onClick={(event) => openAppHttpLink(url, { event })}>
      {t('auto.components.UpdateCard.44324ef542', 'Release notes')}
    </UpdateCardLink>
  )
}

/** The one form every ordinary update card has: the art, a title, the version and what to do. */
export function UpdateOfferCardContent({
  title,
  version,
  link,
  action,
  children,
  onClose
}: {
  title: string
  version: string
  link?: ReactNode
  /** Sits beside the version; without it the version follows the title. */
  action?: ReactNode
  children?: ReactNode
  /** Omitted while the update is required. */
  onClose?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const meta = (
    <div className="flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground">
      <span dir="ltr" className="tabular-nums">
        v{version}
      </span>
      {link}
    </div>
  )
  return (
    <>
      {onClose ? (
        <NoticeCloseButton
          label={t('auto.components.UpdateCard.318d3b4bc7', 'Dismiss update')}
          onClick={onClose}
        />
      ) : null}
      <div role="img" aria-label={t('statusBar.attention.orca', 'Orca')} data-update-card-art="">
        <div data-update-card-logo="" />
      </div>
      <div className="px-4 pt-3.5 pb-4">
        <h3 className="text-base leading-[22px] font-semibold tracking-[-0.01em] text-balance">
          {title}
        </h3>
        {action ? null : <div className="mt-1">{meta}</div>}
        {children ? <div className="mt-2.5 grid gap-3">{children}</div> : null}
        {action ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            {meta}
            <div className="ms-auto">{action}</div>
          </div>
        ) : null}
      </div>
    </>
  )
}
