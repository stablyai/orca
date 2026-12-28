import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'

type NoticeAction = { label: string; onClick: () => void }

export function FeatureEnabledNotice({
  title,
  description,
  settings,
  turnOff,
  gotIt,
  saving = false,
  children
}: {
  title: string
  description: string
  settings: NoticeAction
  turnOff: NoticeAction
  gotIt: NoticeAction
  saving?: boolean
  children?: ReactNode
}): React.JSX.Element {
  return (
    <div
      data-toast-card
      className="ml-auto w-(--width) rounded-lg border border-(--notice-border) bg-(--notice-surface) px-[18px] py-4 text-sm text-popover-foreground shadow-notice"
    >
      <div role="status">
        <p className="text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]">{title}</p>
        <p className="mt-1.5 leading-[1.45] text-(--notice-description) [overflow-wrap:anywhere]">
          {description}
        </p>
        {children}
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <Button
            type="button"
            variant="link-underlined"
            size="inlineInherit"
            disabled={saving}
            onClick={settings.onClick}
          >
            {settings.label}
          </Button>
          <div className="ml-auto flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={turnOff.onClick}
            >
              {turnOff.label}
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={gotIt.onClick}>
              {gotIt.label}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
