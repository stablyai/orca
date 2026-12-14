// Account page rows that open a web console page in the browser (Team & admin, Developer access): an
// icon, a title, one line and "Manage in browser". The page opens signed in with a single-use code.
import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openCloudConsole } from '@/lib/orca-cloud/open-cloud-console'
import type { OrcaCloudConsoleSection } from '../../../../../../shared/orca-cloud-console'

export function AccountConsoleRowView({
  id,
  icon: Icon,
  title,
  description,
  busy,
  onOpen
}: {
  /** Scroll anchor: search results for the row land here. */
  id: string
  icon: LucideIcon
  title: string
  description: string
  busy: boolean
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      id={id}
      className="flex scroll-mt-4 flex-wrap items-center gap-4 border-t border-border/60 pt-5"
    >
      <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-foreground">
        <Icon className="size-5" />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs leading-5 text-muted-foreground">{description}</p>
      </div>
      {/* A plain button, no "Copy link": the page opens signed in with a single-use code. */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-disabled={busy || undefined}
        onClick={busy ? undefined : onOpen}
      >
        {t('settings.cloudConsole.manageInBrowser', 'Manage in browser')}
        <ExternalLink />
      </Button>
    </div>
  )
}

/** The row wired to the console page it opens. */
export function useConsoleOpener(section: OrcaCloudConsoleSection): {
  busy: boolean
  onOpen: () => void
} {
  const [busy, setBusy] = useState(false)
  return {
    busy,
    onOpen: () => {
      setBusy(true)
      void openCloudConsole(section).finally(() => setBusy(false))
    }
  }
}
