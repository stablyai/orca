import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { DialogDisclosure, DialogWarning } from '../../../ui/dialog-parts'

type ProjectAwsPolicySnippetProps = {
  label: string
  copyLabel: string
  json: string
  warningText?: string | null
  defaultOpen?: boolean
}

export function ProjectAwsPolicySnippet({
  label,
  copyLabel,
  json,
  warningText,
  defaultOpen = false
}: ProjectAwsPolicySnippetProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <div className="space-y-1.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <DialogDisclosure variant="code" status="muted" label={label} defaultOpen={defaultOpen}>
            <pre className="whitespace-pre-wrap break-all font-mono text-2xs leading-relaxed text-foreground">
              {json}
            </pre>
          </DialogDisclosure>
        </div>
        <div className="shrink-0">
          <CopyTextButton text={json} label={copyLabel || t('common.copy', 'Copy')} />
        </div>
      </div>
      {warningText ? <DialogWarning>{warningText}</DialogWarning> : null}
    </div>
  )
}
