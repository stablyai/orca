import { Check, Copy } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { isLocalEnvironmentSelector } from '#shared/cli/local-environment-selector'
import { useThisComputerName } from '../../../machine-identity/use-published-machine-name'

export function GeneratedUrlRow({
  label,
  description,
  value,
  copied,
  onCopy,
  quiet = false
}: {
  label: string
  description?: string
  value: string
  copied: boolean
  onCopy: () => void
  quiet?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1">
      <Label variant={quiet ? 'settings' : 'default'}>{label}</Label>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-background/70 px-2 py-1.5">
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[11px] text-muted-foreground">
          {value}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onCopy}
          aria-label={t(
            'auto.components.settings.RuntimePairingGeneratedUrlRows.0495f68959',
            'Copy {{value0}}',
            { value0: label }
          )}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </Button>
        <span role="status" className="sr-only">
          {copied && t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')}
        </span>
      </div>
    </div>
  )
}

/** The access link as a terminal command, for an Orca with no window to paste it into. */
export function NoWindowCommandRow({
  link,
  copiedTarget,
  onCopy
}: {
  link: string
  copiedTarget: string | null
  onCopy: (target: 'command', value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Only what no shell reads inside double quotes: PowerShell also ends a string at curly quotes.
  const typedName = useThisComputerName()
    ?.replace(/[^\p{L}\p{M}\p{N} '._-]/gu, '')
    .trim()
  // `environment add` refuses the reserved name `local`.
  const name = typedName && !isLocalEnvironmentSelector(typedName) ? typedName : 'my-computer'
  // `=` keeps a name that starts with `--` a value.
  const command = `orca environment add --name="${name}" --pairing-code "${link}"`
  return (
    <GeneratedUrlRow
      quiet
      label={t(
        'auto.components.settings.RuntimePairingUrlGenerator.noWindowCommandLabel',
        'Command for an Orca with no window'
      )}
      description={t(
        'auto.components.settings.RuntimePairingUrlGenerator.noWindowCommandHelp',
        'Instead of Add server, run this in a terminal on the other Orca.'
      )}
      value={command}
      copied={copiedTarget === 'command'}
      onCopy={() => onCopy('command', command)}
    />
  )
}

export function UnavailableUrlRow({
  label,
  description
}: {
  label: string
  description: string
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      <div className="rounded-md border border-border/60 px-2 py-1.5">
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
    </div>
  )
}
