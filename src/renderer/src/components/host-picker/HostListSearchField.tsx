import { Input } from '@/components/ui/input'
import { MenuSearchField } from '@/components/ui/MenuSearchField'
import { useTranslate } from '@/i18n/use-translate'
import { searchHostsLabel } from './host-picker-copy'

export function HostListSearchField({
  value,
  onChange,
  inMenu = false
}: {
  value: string
  onChange: (value: string) => void
  inMenu?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = searchHostsLabel(t)
  if (inMenu) {
    return <MenuSearchField label={label} value={value} onChange={onChange} />
  }
  return (
    <div className="p-1">
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        className="h-7"
      />
    </div>
  )
}
