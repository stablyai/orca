import { useEffect, useState } from 'react'
import { ChevronDown, FileUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

export function BrowserCookieFileButton({
  local,
  disabled,
  onImport
}: {
  local: boolean
  disabled: boolean
  onImport: (ardiaProfileName?: string) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [profiles, setProfiles] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    if (!local) {
      return
    }
    let active = true
    void window.api.browser
      .listArdiaFileImportProfiles()
      .then((entries) => {
        if (active) {
          setProfiles(entries)
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [local])

  const label = t('browser.import.fromFile', 'Cookie file…')
  if (!local || profiles.length === 0) {
    return (
      <Button
        type="button"
        variant="ghost-muted"
        size="xs"
        disabled={disabled}
        onClick={() => void onImport()}
      >
        <FileUp className="size-3.5" />
        {label}
      </Button>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost-muted" size="xs" disabled={disabled}>
          <FileUp className="size-3.5" />
          {label}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-xs">
        <DropdownMenuItem onSelect={() => void onImport()}>
          {t('browser.import.chooseFile', 'Choose a cookie file…')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {profiles.map(({ id, name }) => (
          <DropdownMenuItem key={id} onSelect={() => void onImport(name)}>
            <span className="truncate" title={name}>
              {t('browser.import.ardiaProfile', 'Ardia · {{name}}', { name })}
            </span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {t('browser.import.chooseJson', 'Choose JSON…')}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
