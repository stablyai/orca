import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'

/** One row under the whole list keeps hidden test files discoverable; section bulk actions still include them. */
export function HiddenTestFilesRow({ count }: { count: number }): React.JSX.Element | null {
  const t = useTranslate()
  if (count === 0) {
    return null
  }
  return (
    <div className="flex items-center gap-1 px-4 py-2 text-xs text-muted-foreground">
      {t(
        'auto.components.right.sidebar.SourceControl.hiddenTestFiles',
        '{{count}} test files hidden',
        {
          count,
          defaultValue_one: '{{count}} test file hidden'
        }
      )}
      <span aria-hidden="true">·</span>
      <Button
        type="button"
        variant="link-quiet"
        size="inlineText"
        onClick={() =>
          void useAppStore.getState().updateSettings({ sourceControlHideTestFiles: false })
        }
      >
        {t('auto.components.right.sidebar.SourceControl.showTestFiles', 'Show')}
      </Button>
    </div>
  )
}
