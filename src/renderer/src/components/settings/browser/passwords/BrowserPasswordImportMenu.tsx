import { useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { BrowserDataImportDialog } from '../../../browser-pane/import/BrowserDataImportDialog'

const PASSWORDS_ONLY_INITIAL = {
  passwords: true,
  cookies: false,
  history: false,
  extensions: false
} as const

const LOCAL_DESTINATION = { kind: 'local' } as const

export function BrowserPasswordImportMenu({
  browserProfileId,
  disabled,
  onImportCsv,
  onImported
}: {
  browserProfileId: string
  disabled?: boolean
  onImportCsv: () => void
  onImported: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [importOpen, setImportOpen] = useState(false)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={triggerRef} type="button" variant="outline" size="xs" disabled={disabled}>
            <span className="group-data-[compact]/settings-shell:min-w-0 group-data-[compact]/settings-shell:truncate">
              {t('settings.browser.passwords.import', 'Import')}
            </span>
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onSelect={onImportCsv}>
            {t('settings.browser.passwords.importCsv', 'From a CSV file…')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setImportOpen(true)}>
            {t('settings.browser.passwords.importFromBrowser', 'From another browser…')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <BrowserDataImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        profileId={browserProfileId}
        destinationRoute={LOCAL_DESTINATION}
        initialCategories={PASSWORDS_ONLY_INITIAL}
        onCompleted={onImported}
        returnFocusRef={triggerRef}
      />
    </>
  )
}
