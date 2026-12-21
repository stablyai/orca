import { useId } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  buildRunCommands,
  scriptRuntimes,
  type RunConfiguration
} from '@/lib/terminal/quick-commands/run-configuration'

export function RunConfigurationFields({
  config,
  onChange
}: {
  config: RunConfiguration
  onChange: (config: RunConfiguration) => void
}) {
  const t = useTranslate()
  const id = useId()
  const commands = buildRunCommands(config)
  const example = config.runtime === 'node' ? 'src/main.js' : 'src/main.py'
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
        <div className="space-y-2">
          <Label htmlFor={id}>{t('runConfiguration.runtime', 'Runtime')}</Label>
          <Select
            value={config.runtime}
            onValueChange={(runtime) => {
              if (runtime === 'node' || runtime === 'python' || runtime === 'python3') {
                onChange({ ...config, runtime })
              }
            }}
          >
            <SelectTrigger id={id}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {scriptRuntimes.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-file`}>{t('runConfiguration.file', 'Script path')}</Label>
          <Input
            id={`${id}-file`}
            variant="code"
            placeholder={example}
            value={config.program}
            onChange={(event) => onChange({ ...config, program: event.target.value })}
          />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-args`}>{t('runConfiguration.args', 'Arguments')}</Label>
        <Input
          id={`${id}-args`}
          variant="code"
          placeholder={t('runConfiguration.example', '--name "Hello world"')}
          value={config.args}
          onChange={(event) => onChange({ ...config, args: event.target.value })}
        />
      </div>
      {commands ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-md border border-border bg-muted/50 p-3 text-xs">
          <dt>{t('runConfiguration.run', 'Run')}</dt>
          <dd className="break-all font-mono">{commands.run}</dd>
          <dt>{t('runConfiguration.debug', 'Debug in terminal')}</dt>
          <dd className="break-all font-mono">{commands.debug}</dd>
        </dl>
      ) : (
        config.program && (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'runConfiguration.invalid',
              'Check the script extension and arguments. Shell expressions are unsupported.'
            )}
          </p>
        )
      )}
    </div>
  )
}
