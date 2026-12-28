import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function SshAdvancedTextField({
  id,
  label,
  placeholder,
  help,
  value,
  disabled,
  onChange
}: {
  id: string
  label: string
  placeholder: string
  help: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
      <p className="text-[11px] text-muted-foreground">{help}</p>
    </div>
  )
}
